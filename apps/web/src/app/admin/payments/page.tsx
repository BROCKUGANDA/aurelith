"use client";

import { AdminShell } from "@/components/admin/surfaces";
import { AdminCollectionTable } from "@/components/admin/admin-collection-table";
import { RefundsPanel } from "@/components/admin/refunds-panel";

export default function AdminPaymentsRoute() {
  return (
    <AdminShell>
      <div className="flex flex-col gap-8">
        <RefundsPanel />
        <AdminCollectionTable
          collectionPath="payment_intents"
          title="Payment intents"
          description="Payment requests before independent chain or provider verification."
          columns={[
            { key: "orgId", label: "Organization" },
            { key: "rail", label: "Rail" },
            { key: "status", label: "Status" },
            { key: "amountMinor", label: "Amount" },
            { key: "createdAt", label: "Created" },
          ]}
        />
        <AdminCollectionTable
          collectionPath="payment_transactions"
          title="Payment transactions"
          description="Verified settlement ledger entries. Pending transactions never grant entitlements."
          columns={[
            { key: "intentId", label: "Intent" },
            { key: "rail", label: "Rail" },
            { key: "status", label: "Status" },
            { key: "transactionHash", label: "Transaction" },
            { key: "verifiedAt", label: "Verified" },
          ]}
        />
      </div>
    </AdminShell>
  );
}
