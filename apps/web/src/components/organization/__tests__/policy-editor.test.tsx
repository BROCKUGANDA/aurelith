import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PolicyEditor } from "../policy-editor";

const mocks = vi.hoisted(() => ({ get: vi.fn(), write: vi.fn(), publish: vi.fn() }));
vi.mock("@/lib/data/policy-repo", () => ({
  getOrganizationPolicy: mocks.get,
  writeOrganizationPolicy: mocks.write,
  publishOrganizationPolicy: mocks.publish,
}));
const record = {
  orgId: "org-a", schemaVersion: 1, version: 4, publishedVersion: 2, updatedAtMs: 1, publishedAtMs: 1,
  policy: { schemaVersion: 1, enabled: true, allowedModes: ["local"], allowedProviders: ["local"], allowedModels: ["llama"], dataResidency: "local", retentionDays: 30 },
  publishedPolicy: null,
};
function renderEditor(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PolicyEditor orgId="org-a" /></QueryClientProvider>);
}
describe("PolicyEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockResolvedValue(record);
    mocks.write.mockResolvedValue({ ...record, version: 5 });
    mocks.publish.mockResolvedValue({ ...record, version: 6, publishedVersion: 6 });
  });
  it("loads the versioned draft and saves with optimistic concurrency", async () => {
    renderEditor();
    expect(await screen.findByDisplayValue("llama")).toBeTruthy();
    expect(screen.getByText(/Draft version 4/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Allowed models/), { target: { value: "llama, mistral" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(mocks.write).toHaveBeenCalledWith({ orgId: "org-a", expectedVersion: 4, policy: expect.objectContaining({ allowedModels: ["llama", "mistral"] }) }));
    expect(await screen.findByText(/Draft version 5/)).toBeTruthy();
  });
  it("disables publishing while edits are dirty so they cannot be discarded", async () => {
    renderEditor();
    await screen.findByDisplayValue("llama");
    fireEvent.change(screen.getByLabelText(/^Allowed models/), { target: { value: "llama, mistral" } });
    expect(screen.getByRole("button", { name: "Publish draft" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Publish draft" }));
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^Allowed models/)).toHaveValue("llama, mistral");
  });

  it("publishes the saved draft and surfaces stale-version conflicts", async () => {
    renderEditor();
    await screen.findByDisplayValue("llama");
    fireEvent.click(screen.getByRole("button", { name: "Publish draft" }));
    await waitFor(() => expect(mocks.publish).toHaveBeenCalledWith({ orgId: "org-a", expectedVersion: 4 }));
    expect(await screen.findByText(/Published version 6/)).toBeTruthy();
    mocks.write.mockRejectedValueOnce(new Error("policy changed"));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/reload/i);
  });
});
