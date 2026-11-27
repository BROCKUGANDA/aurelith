import { redirect } from "next/navigation";

/**
 * History is the executions list with a 7-day range. A second list would
 * duplicate the query, the filters and the accounting copy, so this route is a
 * redirect and the list page states the choice.
 */
export default function ExecutionHistoryPage() {
  redirect("/app/executions?range=7d");
}
