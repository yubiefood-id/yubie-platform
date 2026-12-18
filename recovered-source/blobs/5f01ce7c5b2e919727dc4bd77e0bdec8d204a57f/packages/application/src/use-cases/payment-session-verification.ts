import type { OrderRecord, PaymentRecord } from "@yubie/domain";
import type { PaymentSessionHandle } from "../ports.js";

/** A provider status is never sufficient proof for another reference/amount. */
export function paymentSessionMatches(payment:PaymentRecord,order:OrderRecord,session:PaymentSessionHandle):boolean {
  if(session.provider!==payment.provider || (session.currency!=null&&session.currency!==payment.currency))return false;
  if(payment.provider==="ipaymu") {
    if(session.referenceId!==order.checkoutRef || session.amount!==payment.amount)return false;
    if(payment.providerSessionId&&session.providerSessionId!==payment.providerSessionId)return false;
    if(payment.providerPaymentId&&session.providerPaymentId!==payment.providerPaymentId)return false;
  } else {
    if(session.referenceId!=null&&session.referenceId!==order.checkoutRef)return false;
    if(session.amount!=null&&session.amount!==payment.amount)return false;
  }
  return true;
}
