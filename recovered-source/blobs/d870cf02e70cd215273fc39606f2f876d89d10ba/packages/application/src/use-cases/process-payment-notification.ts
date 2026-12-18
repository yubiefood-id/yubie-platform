import { paymentStatusFromProviderSession } from "@yubie/domain";
import type { Clock,IdGenerator,PaymentProviderPort,TransactionManager,VerifiedPaymentNotification } from "../ports.js";
import {applyIpaymuCallback} from "./process-ipaymu-callback.js";

export async function processPaymentNotification(notification:VerifiedPaymentNotification,deps:{
  provider:PaymentProviderPort;merchant:string;tx:TransactionManager;clock:Clock;ids:IdGenerator;
}) {
  if(!notification.trxId)return false;
  const checked=await deps.provider.getPaymentSession(notification.trxId);
  if(!checked.ok||!checked.value)return false;
  const authoritativeStatus=paymentStatusFromProviderSession(checked.value.rawStatus);
  if(!authoritativeStatus)return false;
  const result=await applyIpaymuCallback({
    ...notification,merchant:deps.merchant,expectedMerchant:deps.merchant,
    authoritativeStatus,authoritativeReferenceId:checked.value.referenceId??null,authoritativeAmount:checked.value.amount??null,
    dedupeKey:`ipaymu:${notification.referenceId}:${notification.trxId}:${authoritativeStatus}`,
  },deps);
  return result.persisted && result.result!=="pending";
}
