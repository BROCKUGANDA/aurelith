"use client";

import { useParams } from "next/navigation";
import { ProjectDetail } from "@/components/workspace/surfaces";

export default function ProjectDetailRoute() {
  const params = useParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  return <ProjectDetail projectId={id} />;
}
