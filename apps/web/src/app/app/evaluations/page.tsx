import type { Metadata } from "next";
import measuredResult from "@/components/evaluations/data/retrieval-v1.json";
import { EvaluationDashboard } from "@/components/evaluations/evaluation-dashboard";

export const metadata: Metadata = {
  title: "Scientific evaluation",
  description:
    "Measured retrieval evaluation with sample sizes, distributions, confidence intervals and dataset hashes.",
};

export default function EvaluationsPage() {
  return <EvaluationDashboard result={measuredResult} />;
}
