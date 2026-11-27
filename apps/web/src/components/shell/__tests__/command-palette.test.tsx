import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as AdminRepo from "@/lib/data/admin-repo";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  searchOrg: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/db/repositories", () => ({
  listConversations: vi.fn(async () => []),
  listAgents: vi.fn(async () => []),
  listWorkflows: vi.fn(async () => []),
}));
vi.mock("@/lib/data/hooks", () => ({
  useOrgContext: () => ({ context: { orgId: "org_a" }, error: null }),
}));
vi.mock("@/lib/data/admin-repo", async (importOriginal) => {
  const actual = await importOriginal<typeof AdminRepo>();
  return {
    ...actual,
    searchOrg: mocks.searchOrg,
    kindRoute: (hit: AdminRepo.SearchHit) => hit.path,
    searchErrorCopy: (error: { code: string }) => error.code,
  };
});

import { CommandPalette } from "../command-palette";

const hits: AdminRepo.SearchHit[] = [
  { kind: "documents", id: "d1", title: "First document", snippet: "one", score: 1, updatedAtMs: 1, path: "/app/knowledge/d1" },
  { kind: "documents", id: "d2", title: "Second document", snippet: "two", score: 0.9, updatedAtMs: 2, path: "/app/knowledge/d2" },
];

beforeEach(() => {
  mocks.push.mockReset();
  mocks.searchOrg.mockReset().mockResolvedValue({ hits });
});

async function openSearch(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  render(<CommandPalette open onOpenChange={() => undefined} />);
  await user.click(await screen.findByRole("button", { name: "Search" }));
  return user;
}

describe("command palette workspace search keyboard flow", () => {
  it("runs the workspace search on Enter instead of navigating a local command", async () => {
    const user = await openSearch();
    const input = screen.getByRole("searchbox", { name: "Search workspace records" });
    await user.type(input, "needle{Enter}");

    await waitFor(() => expect(mocks.searchOrg).toHaveBeenCalledWith({ orgId: "org_a", query: "needle" }));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(await screen.findByRole("option", { name: /First document/ })).toHaveAttribute("aria-selected", "true");
  });

  it("moves the search cursor with arrows and opens the selected hit on Enter", async () => {
    const user = await openSearch();
    const input = screen.getByRole("searchbox", { name: "Search workspace records" });
    await user.type(input, "needle{Enter}");
    const results = await screen.findByRole("listbox", { name: "Workspace search results" });
    await waitFor(() => expect(within(results).getAllByRole("option")).toHaveLength(2));

    await user.keyboard("{ArrowDown}");
    expect(within(results).getByRole("option", { name: /Second document/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");

    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith("/app/knowledge/d2");
  });
});
