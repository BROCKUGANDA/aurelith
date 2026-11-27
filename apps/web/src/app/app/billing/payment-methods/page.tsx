import type { Metadata } from "next";
import { PaymentMethodsSurface } from "@/components/billing/surfaces";

export const metadata: Metadata = {
  title: "Payment methods",
  description: "Card payments and on-chain settlement options.",
};

export default function PaymentMethodsPage() {
  return <PaymentMethodsSurface />;
}
