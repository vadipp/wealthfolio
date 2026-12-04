import { fireEvent, render, screen, waitFor } from "@/test/render";
import { describe, expect, it, vi } from "vitest";
import { ZeroValuationDialog } from "./zero-valuation-dialog";

describe("explicit zero valuation", () => {
  it("requires a reason and saves an explicit dated manual zero", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<ZeroValuationDialog assetId="synthetic" currency="USD" onSave={save} />);
    fireEvent.click(screen.getByRole("button", { name: "Zero valuation" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Write-down reason"), {
      target: { value: "Synthetic write-down" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0]).toMatchObject({
      assetId: "synthetic",
      dataSource: "MANUAL",
      currency: "USD",
      open: 0,
      high: 0,
      low: 0,
      close: 0,
      adjclose: 0,
      volume: 0,
      notes: "[zero-valuation] Synthetic write-down",
    });
    expect(save.mock.calls[0][0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
  });

  it("retains the reason when the supported save fails", async () => {
    const save = vi.fn().mockRejectedValue(new Error("synthetic failure"));
    render(<ZeroValuationDialog assetId="synthetic" currency="USD" onSave={save} />);
    fireEvent.click(screen.getByRole("button", { name: "Zero valuation" }));
    fireEvent.change(screen.getByLabelText("Write-down reason"), {
      target: { value: "Synthetic reason" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(screen.getByLabelText("Write-down reason")).toHaveValue("Synthetic reason");
  });
});
