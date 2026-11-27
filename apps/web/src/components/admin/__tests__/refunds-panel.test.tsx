import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RefundsPanel, type AdminRefundRequest } from "../refunds-panel";
import { callFunction } from "@/lib/firebase/functions";

vi.mock("@/lib/firebase/functions", () => ({ callFunction: vi.fn() }));

const callMock = vi.mocked(callFunction);

const fiatRequest: AdminRefundRequest = {
  requestId: "refund-fiat",
  kind: "fiat",
  orgId: "org-1",
  paymentId: "payment-1",
  amountMinor: 1200,
  currency: "USD",
  reason: "Duplicate charge",
  destination: null,
  status: "requested",
  requestedBy: "owner-1",
  decidedBy: null,
  decision: null,
  note: null,
  providerRefundId: null,
  createdAtMs: 1767225600000,
  updatedAtMs: 1767225600000,
  decidedAtMs: null,
};

const cryptoRequest: AdminRefundRequest = {
  ...fiatRequest,
  requestId: "refund-crypto",
  kind: "crypto",
  status: "approved_for_treasury",
  decision: "approve",
  decidedBy: "platform-1",
  destination: "treasury-address",
};

function page(requests: readonly AdminRefundRequest[]) {
  return { requests, nextCursor: null };
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RefundsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  callMock.mockReset();
});

describe("RefundsPanel", () => {
  it("sends the exact fiat approval payload and refreshes after confirmation", async () => {
    callMock.mockImplementation(async (name) => {
      if (name === "listRefundRequests") return page([fiatRequest]);
      if (name === "approveFiatRefund") return { requestId: "refund-fiat", status: "succeeded" };
      throw new Error(`unexpected callable ${name}`);
    });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Approve fiat refund" }));

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("approveFiatRefund", {
        orgId: "org-1",
        requestId: "refund-fiat",
        decision: "approve",
      });
    });
    expect(callMock.mock.calls.filter(([name]) => name === "listRefundRequests")).toHaveLength(2);
  });

  it("sends the exact crypto denial payload without claiming a chain transfer", async () => {
    callMock.mockImplementation(async (name) => {
      if (name === "listRefundRequests") return page([{ ...cryptoRequest, status: "requested", decision: null }]);
      if (name === "approveCryptoRefund") return { requestId: "refund-crypto", status: "denied" };
      throw new Error(`unexpected callable ${name}`);
    });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Deny crypto refund" }));

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("approveCryptoRefund", {
        orgId: "org-1",
        requestId: "refund-crypto",
        decision: "deny",
      });
    });
  });

  it("describes treasury authorization honestly and hides actions for decided requests", async () => {
    callMock.mockResolvedValue(page([cryptoRequest]));
    renderPanel();

    expect(await screen.findByText(/authorized for treasury execution/i)).toBeInTheDocument();
    expect(screen.getByText(/no on-chain transfer is claimed/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approve crypto refund/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /deny crypto refund/i })).not.toBeInTheDocument();
  });

  it("shows loading, error, and empty states", async () => {
    let rejectList: ((reason: Error) => void) | undefined;
    callMock.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectList = reject; }),
    );
    const view = renderPanel();
    expect(screen.getByRole("status")).toHaveTextContent(/loading refund requests/i);

    rejectList?.(new Error("network unavailable"));
    expect(await screen.findByRole("alert")).toHaveTextContent("network unavailable");

    callMock.mockResolvedValue(page([]));
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText("No refund requests")).toBeInTheDocument();
    expect(view.container).toBeTruthy();
  });

  it("passes filters and follows the server cursor", async () => {
    callMock.mockImplementation(async (_name, payload) => {
      const input = payload as { cursor?: string };
      return input.cursor === "refund-fiat"
        ? page([{ ...fiatRequest, requestId: "refund-next" }])
        : { requests: [fiatRequest], nextCursor: "refund-fiat" };
    });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Kind"), { target: { value: "fiat" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "requested" } });
    await waitFor(() => {
      expect(callMock).toHaveBeenLastCalledWith("listRefundRequests", {
        kind: "fiat",
        status: "requested",
        limit: 25,
      });
    });
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    await waitFor(() => {
      expect(callMock).toHaveBeenLastCalledWith("listRefundRequests", {
        kind: "fiat",
        status: "requested",
        limit: 25,
        cursor: "refund-fiat",
      });
    });
  });
});
