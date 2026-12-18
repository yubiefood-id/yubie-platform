import { createHash, randomUUID } from "node:crypto";
import { expandInventoryDemand, productFamilies, type InventorySkuPolicy } from "@yubie/domain";
import type { Database } from "../client.js";

export interface InventoryOnboardingInput {
  operationId: string; actor: string; reason: string; countedAt: string;
  policies: InventorySkuPolicy[];
  lots: Array<{
    productId: string; sizeId: string; lotCode: string; unitOfMeasure: string;
    expiryDate: string; countedUncommittedQuantity: number; expectedAvailable: number;
    status: "received" | "quarantined" | "released" | "recalled" | "depleted";
    qcApprovalRef?: string | undefined;
  }>;
}

/** Explicit count reconciliation, never a seed. Counted quantity EXCLUDES
 * committed/reserved customer stock; the operator must reconcile those units
 * separately before signing this input. The operation identity is immutable. */
export class PostgresInventoryOnboarding {
  constructor(private readonly database: Database) {}

  async run(input: InventoryOnboardingInput, apply: boolean) {
    validate(input);
    const inputHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return this.database.client.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('inventory-onboarding',0))`;
      const prior = await tx`SELECT input_hash, result FROM inventory_onboarding_operations WHERE operation_id=${input.operationId}`;
      if (prior[0]) {
        if (prior[0].input_hash !== inputHash) throw new Error("Operation identity already belongs to a different input");
        return prior[0].result as { applied: boolean; adjustments: Array<{ productId: string; sizeId: string; lotCode: string; before: number; after: number; delta: number }> };
      }
      if (Math.abs(Date.now() - Date.parse(input.countedAt)) > 15*60*1000) throw new Error("Physical count is stale; recount under an admission freeze");
      // Lock packaging before lots, matching checkout's lock order.
      await tx`SELECT product_id FROM inventory_sku_policies ORDER BY product_id,size_id FOR UPDATE`;
      const adjustments = [];
      for (const lot of [...input.lots].sort((a,b)=>a.productId.localeCompare(b.productId)||a.sizeId.localeCompare(b.sizeId)||a.lotCode.localeCompare(b.lotCode))) {
        const rows = await tx`SELECT id,quantity_on_hand FROM inventory_lots WHERE product_id=${lot.productId} AND size_id=${lot.sizeId} AND lot_code=${lot.lotCode} FOR UPDATE`;
        const current = rows[0]; const before = current?.quantity_on_hand ?? 0;
        if (before !== lot.expectedAvailable) throw new Error("Inventory baseline is stale; rerun the dry-run and verify the count");
        const delta = lot.countedUncommittedQuantity-before;
        adjustments.push({productId:lot.productId,sizeId:lot.sizeId,lotCode:lot.lotCode,before,after:lot.countedUncommittedQuantity,delta});
        if (!apply) continue;
        const id = current?.id ?? `lot_${randomUUID()}`;
        if (current) {
          await tx`UPDATE inventory_lots SET quantity_on_hand=${lot.countedUncommittedQuantity},expiry_date=${lot.expiryDate},status=${lot.status},qc_approval_ref=${lot.qcApprovalRef??null},unit_of_measure=${lot.unitOfMeasure},released_at=${lot.status==="released"?new Date().toISOString():null},release_reason=${lot.status==="released"?input.reason:null},updated_at=now() WHERE id=${id}`;
        } else {
          await tx`INSERT INTO inventory_lots(id,product_id,size_id,lot_code,quantity_on_hand,expiry_date,status,qc_approval_ref,unit_of_measure,released_at,release_reason,created_at,updated_at) VALUES(${id},${lot.productId},${lot.sizeId},${lot.lotCode},${lot.countedUncommittedQuantity},${lot.expiryDate},${lot.status},${lot.qcApprovalRef??null},${lot.unitOfMeasure},${lot.status==="released"?new Date().toISOString():null},${lot.status==="released"?input.reason:null},now(),now())`;
        }
        await tx`INSERT INTO inventory_movements(id,lot_id,product_id,size_id,movement_type,quantity_delta,reason,occurred_at) VALUES(${'mov_'+randomUUID()},${id},${lot.productId},${lot.sizeId},${current?"adjust":"receive"},${delta},${input.operationId+":"+input.reason},now())`;
      }
      if (apply) {
        for (const policy of input.policies) {
          const priorPolicy = await tx`SELECT version,components,approval_ref FROM inventory_sku_policies WHERE product_id=${policy.productId} AND size_id=${policy.sizeId}`;
          if (priorPolicy[0] && (JSON.stringify(priorPolicy[0].components)!==JSON.stringify(policy.components) || priorPolicy[0].approval_ref!==policy.approvalRef) && policy.version<=priorPolicy[0].version) throw new Error("Changed packaging requires a new approved version");
          await tx`INSERT INTO inventory_sku_policies(product_id,size_id,version,components,approval_ref,approved_by,approved_at) VALUES(${policy.productId},${policy.sizeId},${policy.version},${JSON.stringify(policy.components)}::jsonb,${policy.approvalRef},${input.actor},now()) ON CONFLICT(product_id,size_id) DO UPDATE SET version=EXCLUDED.version,components=EXCLUDED.components,approval_ref=EXCLUDED.approval_ref,approved_by=EXCLUDED.approved_by,approved_at=EXCLUDED.approved_at`;
        }
      }
      const result = {applied:apply,adjustments};
      if (apply) {
        await tx`INSERT INTO inventory_onboarding_operations(operation_id,input_hash,input_snapshot,result,actor,reason,occurred_at) VALUES(${input.operationId},${inputHash},${JSON.stringify(input)}::jsonb,${JSON.stringify(result)}::jsonb,${input.actor},${input.reason},now())`;
        await tx`INSERT INTO audit_events(id,actor,action,resource_type,resource_id,occurred_at) VALUES(${'audit_'+randomUUID()},${input.actor},'inventory.count_applied','inventory-operation',${input.operationId},now())`;
        await tx`INSERT INTO outbox_events(id,event_type,aggregate_type,aggregate_id,payload_json,dedupe_key,status,available_at,attempt_count) VALUES(${'outbox_'+randomUUID()},'inventory.count_applied','inventory-operation',${input.operationId},${JSON.stringify({operationId:input.operationId})},${'inventory:'+input.operationId},'pending',now(),0)`;
      }
      return result;
    });
  }
}

function validate(input: InventoryOnboardingInput) {
  if (!input || !/^[A-Za-z0-9_-]{1,100}$/.test(input.operationId) || !input.actor?.trim() || !input.reason?.trim() || !Number.isFinite(Date.parse(input.countedAt)) || !Array.isArray(input.lots) || !input.lots.length || !Array.isArray(input.policies)) throw new Error("Invalid inventory count metadata");
  const validSku = (productId:string,sizeId:string) => productFamilies.some(p=>p.id===productId && p.sizes.some(s=>s.id===sizeId));
  const seen = new Set<string>();
  for (const lot of input.lots) {
    const key = JSON.stringify([lot.productId,lot.sizeId,lot.lotCode]);
    if (seen.has(key)) throw new Error("Duplicate physical lot in count"); seen.add(key);
    if (!validSku(lot.productId,lot.sizeId) || !lot.lotCode?.trim() || !lot.unitOfMeasure?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(lot.expiryDate) || !Number.isFinite(Date.parse(lot.expiryDate)) || !Number.isSafeInteger(lot.countedUncommittedQuantity) || lot.countedUncommittedQuantity<0 || !Number.isSafeInteger(lot.expectedAvailable) || lot.expectedAvailable<0 || !["received","quarantined","released","recalled","depleted"].includes(lot.status)) throw new Error("Invalid physical count/lot");
    if (lot.status==="released" && (!lot.qcApprovalRef?.trim() || lot.expiryDate<=new Date().toISOString().slice(0,10))) throw new Error("QC release evidence and future expiry are required");
  }
  const seenPolicies = new Set<string>();
  for (const policy of input.policies) {
    const key = policy.productId+"/"+policy.sizeId;
    if (seenPolicies.has(key)) throw new Error("Duplicate packaging instruction"); seenPolicies.add(key);
    if (!validSku(policy.productId,policy.sizeId) || policy.components.some(c=>!validSku(c.productId,c.sizeId))) throw new Error("Unknown packaging SKU");
    expandInventoryDemand([{productId:policy.productId,sizeId:policy.sizeId,quantity:1}],[policy]);
  }
}
