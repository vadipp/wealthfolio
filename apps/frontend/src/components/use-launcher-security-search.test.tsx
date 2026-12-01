import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { searchTicker } from "@/adapters";
import type { Asset, SymbolSearchResult } from "@/lib/types";
import { openLauncherSecurity } from "./launcher-security";
import { useLauncherSecuritySearch } from "./use-launcher-security-search";
vi.mock("@/adapters", () => ({ searchTicker: vi.fn() }));
vi.mock("./launcher-security", () => ({ openLauncherSecurity: vi.fn() }));
function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const result = { symbol: "DEMO" } as SymbolSearchResult;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(searchTicker).mockResolvedValue([result]);
});
it("debounces typing, searches only while open, and never creates on typing", async () => {
  const { result: hook, rerender } = renderHook(
    ({ open, query }) => useLauncherSecuritySearch(open, query),
    { wrapper: Wrapper, initialProps: { open: false, query: "DEMO" } },
  );
  await new Promise((r) => setTimeout(r, 350));
  expect(searchTicker).not.toHaveBeenCalled();
  rerender({ open: true, query: "D" });
  rerender({ open: true, query: "DE" });
  rerender({ open: true, query: "DEMO" });
  await waitFor(() => expect(hook.current.results).toEqual([result]));
  expect(searchTicker).toHaveBeenCalledTimes(1);
  expect(searchTicker).toHaveBeenCalledWith("DEMO");
  expect(openLauncherSecurity).not.toHaveBeenCalled();
});
it("hides prior results immediately and ignores late query responses", async () => {
  let finish!: (value: SymbolSearchResult[]) => void;
  vi.mocked(searchTicker).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { result: hook, rerender } = renderHook(
    ({ query }) => useLauncherSecuritySearch(true, query),
    { wrapper: Wrapper, initialProps: { query: "OLD" } },
  );
  await waitFor(() => expect(searchTicker).toHaveBeenCalledWith("OLD"));
  rerender({ query: "NEW" });
  expect(hook.current.results).toEqual([]);
  act(() => finish([{ symbol: "OLD" } as SymbolSearchResult]));
  await waitFor(() => expect(hook.current.results).toEqual([result]));
});
it("guards duplicate clicks and suppresses navigation after dismissal", async () => {
  let finish!: (value: Asset) => void;
  vi.mocked(openLauncherSecurity).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const onOpen = vi.fn();
  const { result: hook, rerender } = renderHook(
    ({ open }) => useLauncherSecuritySearch(open, "DEMO"),
    { wrapper: Wrapper, initialProps: { open: true } },
  );
  let selected!: Promise<void>;
  act(() => {
    selected = hook.current.select(result, onOpen);
    void hook.current.select(result, onOpen);
  });
  expect(openLauncherSecurity).toHaveBeenCalledTimes(1);
  rerender({ open: false });
  await act(async () => {
    finish({ id: "synthetic", displayCode: "DEMO" } as Asset);
    await selected;
  });
  expect(onOpen).not.toHaveBeenCalled();
  expect(hook.current.selecting).toBe(false);
});
it("opens the ordinary saved identity and handles failed selection for retry", async () => {
  vi.mocked(openLauncherSecurity).mockRejectedValueOnce(new Error("synthetic"));
  const onOpen = vi.fn();
  const { result: hook } = renderHook(() => useLauncherSecuritySearch(true, "DEMO"), {
    wrapper: Wrapper,
  });
  await act(() => hook.current.select(result, onOpen));
  expect(hook.current.selectionError).toBe(true);
  vi.mocked(openLauncherSecurity).mockResolvedValue({
    id: "synthetic",
    displayCode: "DEMO",
    name: "Synthetic",
  } as Asset);
  await act(() => hook.current.select(result, onOpen));
  expect(onOpen).toHaveBeenCalledWith(
    "synthetic",
    "DEMO",
    "Synthetic",
    expect.objectContaining({ id: "synthetic" }),
  );
  expect(hook.current.selectionError).toBe(false);
});
it("retains a useful search error without exposing stale results", async () => {
  vi.mocked(searchTicker).mockRejectedValue(new Error("synthetic"));
  const { result: hook } = renderHook(() => useLauncherSecuritySearch(true, "DEMO"), {
    wrapper: Wrapper,
  });
  await waitFor(() => expect(hook.current.isError).toBe(true));
  expect(hook.current.results).toEqual([]);
});

it("requires a separate explicit choice before creating an uncertain listing", async () => {
  const { LauncherSecurityConflict } = await import("./launcher-security-identity");
  const saved = { id: "synthetic-saved", displayCode: "DEMO" } as Asset;
  vi.mocked(openLauncherSecurity).mockRejectedValueOnce(new LauncherSecurityConflict([saved]));
  const onOpen = vi.fn();
  const { result: hook } = renderHook(() => useLauncherSecuritySearch(true, "DEMO"), {
    wrapper: Wrapper,
  });
  await act(() => hook.current.select(result, onOpen));
  expect(hook.current.review?.candidates).toEqual([saved]);
  expect(onOpen).not.toHaveBeenCalled();
  vi.mocked(openLauncherSecurity).mockResolvedValue(saved);
  await act(() => hook.current.resolveReview());
  expect(openLauncherSecurity).toHaveBeenLastCalledWith(
    result,
    expect.any(Function),
    expect.any(Function),
    true,
  );
  expect(onOpen).toHaveBeenCalledOnce();
});

it("clears identity review when the query changes and cannot act on the old result", async () => {
  const { LauncherSecurityConflict } = await import("./launcher-security-identity");
  vi.mocked(openLauncherSecurity).mockRejectedValueOnce(
    new LauncherSecurityConflict([{ id: "synthetic" } as Asset]),
  );
  const { result: hook, rerender } = renderHook(
    ({ query }) => useLauncherSecuritySearch(true, query),
    { wrapper: Wrapper, initialProps: { query: "OLD" } },
  );
  await act(() => hook.current.select(result, vi.fn()));
  expect(hook.current.review).not.toBeNull();
  rerender({ query: "NEW" });
  expect(hook.current.review).toBeNull();
  await act(() => hook.current.resolveReview());
  expect(openLauncherSecurity).toHaveBeenCalledTimes(1);
});
