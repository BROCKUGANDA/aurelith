"use client";

import { useParams } from "next/navigation";
import { IntegrationDetail } from "@/components/integrations/surfaces";

export default function IntegrationDetailRoute() {
  const params = useParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  return <IntegrationDetail integrationId={id} />;
}
