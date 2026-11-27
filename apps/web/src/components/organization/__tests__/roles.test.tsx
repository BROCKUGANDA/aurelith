import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OrganizationRoles } from "../surfaces";
import type * as OrganizationRepo from "@/lib/data/organization-repo";

const mocks = vi.hoisted(() => ({
  list: vi.fn(), create: vi.fn().mockResolvedValue(undefined), update: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/data/organization-repo", async (original) => ({
  ...(await original<typeof OrganizationRepo>()),
  listCustomRoles: mocks.list,
  createCustomRole: mocks.create,
  updateCustomRole: mocks.update,
  deleteCustomRole: mocks.remove,
}));
vi.mock("@/lib/data/hooks", () => ({ useOrgContext: () => ({ context: { orgId: "org-a", isAdmin: true }, error: null }) }));

describe("custom role administration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue([{ roleId: "custom.analyst", key: "custom.analyst", name: "Analyst", permissionKeys: ["usage.read"] }]);
  });

  it("renders permissionKeys and creates roles through the callable transport", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><OrganizationRoles /></QueryClientProvider>);
    expect((await screen.findAllByText("usage.read")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByLabelText(/^Role key/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/^Role key/), { target: { value: "custom.auditor" } });
    fireEvent.change(screen.getByLabelText(/^Role name/), { target: { value: "Auditor" } });
    fireEvent.click(screen.getByRole("button", { name: "Create custom role" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({ orgId: "org-a", key: "custom.auditor", name: "Auditor", permissionKeys: ["usage.read"] }));
  });
});
