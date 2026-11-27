"use client";

import { useQuery } from "@tanstack/react-query";
import { collection, getDocs, limit, query } from "firebase/firestore";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { toAurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";

export interface AdminCollectionColumn {
  readonly key: string;
  readonly label: string;
}

export interface AdminCollectionRow {
  readonly id: string;
  readonly data: Record<string, unknown>;
}

export function formatAdminValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(formatAdminValue).join(", ");
  if (typeof value === "object") {
    const serialized = JSON.stringify(value);
    return serialized.length > 180 ? `${serialized.slice(0, 177)}…` : serialized;
  }
  return String(value);
}

export function AdminCollectionTable({
  collectionPath,
  title,
  description,
  columns,
  rowLimit = 200,
}: {
  readonly collectionPath: string;
  readonly title: string;
  readonly description: string;
  readonly columns: readonly AdminCollectionColumn[];
  readonly rowLimit?: number;
}) {
  const records = useQuery<AdminCollectionRow[]>({
    queryKey: ["admin", "collection", collectionPath, rowLimit],
    queryFn: async () => {
      const snapshot = await getDocs(query(collection(getFirestoreDb(), collectionPath), limit(rowLimit)));
      return snapshot.docs.map((document) => ({ id: document.id, data: document.data() }));
    },
    staleTime: 15_000,
  });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={title} description={description} />
      <Card>
        <CardContent>
          {records.isLoading ? <Skeleton className="h-40 w-full" /> : null}
          {records.isError ? (
            <ErrorState
              error={toAurelithError(records.error, { context: { operation: `admin:${collectionPath}` } })}
              onRetry={() => records.refetch()}
            />
          ) : null}
          {records.data !== undefined && records.data.length === 0 ? (
            <EmptyState
              title={`No ${title.toLowerCase()} records`}
              description="The server returned an empty collection. No values have been invented."
              compact
            />
          ) : null}
          {records.data !== undefined && records.data.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-body-sm">
                <thead>
                  <tr className="border-b border-line">
                    <th className="px-3 py-2 font-medium text-ink-secondary">Record</th>
                    {columns.map((column) => (
                      <th key={column.key} className="px-3 py-2 font-medium text-ink-secondary">
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {records.data.map((row) => (
                    <tr key={row.id} className="border-b border-line-subtle last:border-0">
                      <td className="px-3 py-2 font-mono text-caption text-ink">{row.id}</td>
                      {columns.map((column) => (
                        <td key={column.key} className="max-w-72 px-3 py-2 text-ink-secondary">
                          {formatAdminValue(row.data[column.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
