import type { Metadata } from "next";
import { CryptoCheckout } from "@/components/billing/crypto-surface";

export const metadata: Metadata = {
  title: "Crypto payment",
  description: "Server-issued payment intent with EIP-1193 wallet signing and on-chain verification.",
};

export default function CryptoPage() {
  return <CryptoCheckout />;
}
