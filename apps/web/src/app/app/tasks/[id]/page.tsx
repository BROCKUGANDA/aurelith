"use client";

import { useParams } from "next/navigation";
import { TaskDetail } from "@/components/workspace/task-detail";

export default function TaskDetailPage() {
  const params = useParams<{ id: string }>();
  return <TaskDetail taskId={typeof params.id === "string" ? params.id : ""} />;
}
