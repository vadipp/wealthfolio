import { test, expect, type Page, type Locator } from "./fixtures";
import { api, createAccount, createActivity } from "./api";
import { BASE_URL, completeOnboardingIfNeeded, gotoAppPath } from "./helpers";
import { PHONE } from "./phone";

interface Asset {
  id: string;
  instrumentSymbol?: string;
  instrumentExchangeMic?: string;
  quoteCcy: string;
}
const assets = (page: Page) => api<Asset[]>(page, "GET", "/assets");
const assetUrl = (id: string) => `${BASE_URL}/holdings/${id}`;
async function search(page: Page, query: string) {
  await page.keyboard.press("Escape");
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page.getByRole("link", { name: "Search", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "Search...", exact: true }).click();
  }
  const dialog = page.getByRole("dialog").last();
  await dialog.getByRole("combobox").fill(query);
  return dialog;
}
async function assertChart(page: Page) {
  await expect(page.locator(".recharts-wrapper:visible").first()).toBeVisible({ timeout: 30000 });
  try {
    await expect(page.locator(".recharts-area-curve:visible").first()).toBeVisible({
      timeout: 30000,
    });
  } catch (error) {
    const assetId = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) || "");
    const stored = await api<unknown[]>(
      page,
      "GET",
      `/market-data/quotes/history?symbol=${encodeURIComponent(assetId)}`,
    );
    console.log("Synthetic stored quote count", stored.length);
    console.log(
      "Synthetic chart event counts",
      await page.evaluate(
        () => (window as unknown as { __chartEvents?: Record<string, number> }).__chartEvents,
      ),
    );
    throw error;
  }
}
async function selectChart(page: Page, option: Locator) {
  const previous = page.url();
  await option.click();
  await expect(page).not.toHaveURL(previous);
  await expect(page).toHaveURL(/\/holdings\//);
  await assertChart(page);
}
async function stock(page: Page, symbol: string, mic: string, currency: string, manual = false) {
  return api<Asset>(page, "POST", "/assets", {
    kind: "INVESTMENT",
    displayCode: symbol,
    name: `Synthetic ${symbol} stock`,
    isActive: true,
    quoteMode: manual ? "MANUAL" : "MARKET",
    quoteCcy: currency,
    instrumentType: "EQUITY",
    instrumentSymbol: symbol,
    instrumentExchangeMic: mic,
  });
}

test("global search opens owned, unowned and new listings with price history only", async ({
  page,
}) => {
  test.setTimeout(120000);
  await completeOnboardingIfNeeded(page);
  const account = await createAccount(page, { name: "Synthetic launcher account" });
  const owned = await stock(page, "AAPL", "XNAS", "USD");
  await createActivity(page, {
    accountId: account.id,
    activityType: "BUY",
    activityDate: "2026-01-05T12:00:00Z",
    quantity: 1,
    unitPrice: 100,
    currency: "USD",
    asset: { id: owned.id },
  });
  const unowned = await stock(page, "UNHELD", "XNAS", "USD", true);
  await gotoAppPath(page, "/holdings");
  let dialog = await search(page, "UNHELD");
  await expect(
    dialog.getByRole("group", { name: "Saved securities" }).getByRole("option"),
  ).toHaveCount(1);
  await dialog.getByRole("option", { name: /UNHELD/ }).click();
  await expect(page).toHaveURL(assetUrl(unowned.id));
  dialog = await search(page, "AAPL");
  await dialog.getByRole("option", { name: /AAPL/ }).last().click();
  await expect(page).toHaveURL(assetUrl(owned.id));
  const before = await assets(page);
  const activityBefore = await api(page, "POST", "/activities/search", { page: 0, pageSize: 100 });
  let releaseHistory!: () => void;
  const historyGate = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
  await page.route("**/api/v1/market-data/quotes/history*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const id = new URL(route.request().url()).searchParams.get("symbol");
    if (
      Array.isArray(data) &&
      data.length > 0 &&
      new URL(page.url()).pathname === `/holdings/${id}`
    ) {
      await historyGate;
    }
    // A later completion event may cancel an older React Query refetch.
    await route.fulfill({ response }).catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes("Route is already handled"))
        throw error;
    });
  });
  dialog = await search(page, "NVDA");
  const market = dialog.getByRole("group", { name: "Market search" });
  await expect(market.getByRole("option", { name: /NVDA/ })).toBeVisible();
  expect(await assets(page)).toHaveLength(before.length);
  await page.screenshot({ path: test.info().outputPath("search-desktop.png"), fullPage: true });
  await market.getByRole("option", { name: /NVDA/ }).click();
  try {
    await expect(page).not.toHaveURL(assetUrl(owned.id));
    await expect(page.getByTestId("asset-history-progress")).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("history-loading-desktop.png"),
      fullPage: true,
    });
  } finally {
    releaseHistory();
  }
  await page.unrouteAll({ behavior: "wait" });
  await assertChart(page);
  await expect(page.getByText(/Synthetic e2e profile for NVIDIA/)).toBeVisible({ timeout: 30000 });
  const created = (await assets(page)).filter(
    (asset) => !before.some((previous) => previous.id === asset.id),
  );
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({
    instrumentSymbol: "NVDA",
    instrumentExchangeMic: "XNAS",
    quoteCcy: "USD",
  });
  const positions = await api<{ holdings: { instrument?: { id: string } }[] }>(
    page,
    "POST",
    "/holdings/list/query",
    { filter: { type: "all" } },
  );
  expect(positions.holdings.some((position) => position.instrument?.id === created[0].id)).toBe(
    false,
  );
  expect(await api(page, "POST", "/activities/search", { page: 0, pageSize: 100 })).toEqual(
    activityBefore,
  );
  await page.screenshot({ path: test.info().outputPath("chart-desktop.png"), fullPage: true });
  dialog = await search(page, "NVDA");
  await dialog
    .getByRole("group", { name: "Saved securities" })
    .getByRole("option", { name: /NVDA/ })
    .click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(assetUrl(created[0].id));
  expect(await assets(page)).toHaveLength(before.length + 1);
  dialog = await search(page, "Synthetic launcher account");
  await dialog.getByRole("option", { name: "Synthetic launcher account", exact: true }).click();
  await expect(page).toHaveURL(`${BASE_URL}/accounts/${account.id}`);
  dialog = await search(page, "Manage securities");
  await dialog.getByRole("option", { name: /manage securities/i, exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/securities$/);
});

test("listing choices preserve exchange and crypto currency, and errors do not create", async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.addInitScript(() => {
    const Native = window.EventSource;
    const state = window as unknown as { __chartEvents: Record<string, number> };
    state.__chartEvents = {};
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        for (const name of [
          "open",
          "error",
          "market:sync-start",
          "market:sync-complete",
          "portfolio:update-complete",
        ]) {
          this.addEventListener(name, () => {
            state.__chartEvents[name] = (state.__chartEvents[name] ?? 0) + 1;
          });
        }
      }
    };
  });
  await completeOnboardingIfNeeded(page);
  await gotoAppPath(page, "/");
  let dialog = await search(page, "SHOP");
  const market = dialog.getByRole("group", { name: "Market search" });
  await expect(market.getByRole("option", { name: /XTSE.*CAD/ })).toBeVisible();
  await expect(market.getByRole("option", { name: /XNAS.*USD/ })).toBeVisible();
  await selectChart(page, market.getByRole("option", { name: /XTSE.*CAD/ }));
  const canadian = (await assets(page)).find(
    (asset) => asset.instrumentSymbol === "SHOP" && asset.instrumentExchangeMic === "XTSE",
  );
  expect(canadian?.quoteCcy).toBe("CAD");
  dialog = await search(page, "SHOP.TO");
  await dialog.getByRole("option", { name: /SHOP/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(assetUrl(canadian!.id));
  dialog = await search(page, "BTC-USD");
  await selectChart(
    page,
    dialog.getByRole("group", { name: "Market search" }).getByRole("option", { name: /BTC/ }),
  );
  expect(
    (await assets(page)).some(
      (asset) => asset.instrumentSymbol === "BTC" && asset.quoteCcy === "USD",
    ),
  ).toBe(true);
  const count = (await assets(page)).length;
  await page.route("**/api/v1/market-data/resolve-currency*", (route) =>
    route.fulfill({ status: 503, body: "synthetic unavailable" }),
  );
  dialog = await search(page, "MSFT");
  await dialog
    .getByRole("group", { name: "Market search" })
    .getByRole("option", { name: /MSFT/ })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("Could not open");
  expect(await assets(page)).toHaveLength(count);
  await page.unroute("**/api/v1/market-data/resolve-currency*");
  await page.route("**/api/v1/market-data/search*", (route) =>
    route.fulfill({ status: 503, body: "synthetic unavailable" }),
  );
  await dialog.getByRole("combobox").fill("FAILURE");
  await expect(dialog.getByRole("alert")).toContainText("Market search unavailable");
  expect(await assets(page)).toHaveLength(count);
});

test.describe("phone", () => {
  test.use(PHONE);
  test("saved unowned securities and market search fit a phone and RTL", async ({ page }) => {
    await completeOnboardingIfNeeded(page);
    await gotoAppPath(page, "/?dir=rtl");
    const dialog = await search(page, "NVDA");
    await expect(dialog.getByRole("option", { name: /NVDA/ })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("search-phone-rtl.png"), fullPage: true });
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await selectChart(page, dialog.getByRole("option", { name: /NVDA/ }).last());
    await page.screenshot({ path: test.info().outputPath("chart-phone.png"), fullPage: true });
  });
});

test("same-ticker holdings keep distinct keyboard selections", async ({ page }) => {
  test.setTimeout(90000);
  await completeOnboardingIfNeeded(page);
  const account = await createAccount(page, { name: "Synthetic cross-listing account" });
  const listings = [];
  for (const [mic, currency] of [
    ["XNAS", "USD"],
    ["XTSE", "CAD"],
  ]) {
    const asset = await stock(page, "SHOP", mic, currency);
    listings.push(asset);
    await createActivity(page, {
      accountId: account.id,
      activityType: "BUY",
      activityDate: "2026-02-05T12:00:00Z",
      quantity: 1,
      unitPrice: 10,
      currency,
      asset: { id: asset.id },
    });
  }
  await gotoAppPath(page, "/holdings");
  const dialog = await search(page, "SHOP");
  const group = dialog.getByRole("group", { name: "Holdings", exact: true });
  await expect(group.getByRole("option")).toHaveCount(2, { timeout: 30000 });
  const us = group.getByRole("option", { name: /XNAS.*USD/ });
  const canada = group.getByRole("option", { name: /XTSE.*CAD/ });
  await us.hover();
  await expect(us).toHaveAttribute("data-selected", "true");
  await expect(canada).toHaveAttribute("data-selected", "false");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(assetUrl(listings[0].id));
});

test("same-ticker uncertainty requires a choice and price-only pages explain ownership", async ({
  page,
}) => {
  test.setTimeout(120000);
  await completeOnboardingIfNeeded(page);
  const account = await createAccount(page, { name: "Synthetic identity review" });
  const legacy = await stock(page, "MSFT", "XNYS", "USD");
  await createActivity(page, {
    accountId: account.id,
    activityType: "BUY",
    activityDate: "2026-01-05T12:00:00Z",
    quantity: 1,
    unitPrice: 100,
    currency: "USD",
    asset: { id: legacy.id },
  });
  await page.setViewportSize(PHONE.viewport);
  await gotoAppPath(page, "/holdings?dir=rtl");
  let dialog = await search(page, "MSFT");
  const before = await assets(page);
  await dialog
    .getByRole("group", { name: "Market search" })
    .getByRole("option", { name: /MSFT/ })
    .click();
  const review = dialog.getByRole("region", { name: "Possible match in your portfolio" });
  await expect(review).toBeVisible();
  expect(await assets(page)).toEqual(before);
  await page.screenshot({ path: test.info().outputPath("identity-review-phone.png") });
  await review.getByRole("button", { name: /Open saved security/ }).focus();
  await review.getByRole("button", { name: /Open saved security/ }).press("Enter");
  await expect(page).toHaveURL(assetUrl(legacy.id));
  await expect(page.getByTestId("asset-no-position")).toHaveCount(0);
  dialog = await search(page, "MSFT");
  await dialog
    .getByRole("group", { name: "Market search" })
    .getByRole("option", { name: /MSFT/ })
    .click();
  await dialog.getByRole("button", { name: "Keep selected listing separate", exact: true }).click();
  await expect(page).not.toHaveURL(assetUrl(legacy.id));
  await assertChart(page);
  await expect(page.getByTestId("asset-no-position")).toContainText("No position");
  const after = await assets(page);
  expect(after.length).toBe(before.length + 1);
  expect(after.find((a) => a.id === legacy.id)).toEqual(before.find((a) => a.id === legacy.id));
  await page.screenshot({ path: test.info().outputPath("price-only-phone.png") });
  await createActivity(page, {
    accountId: account.id,
    activityType: "SELL",
    activityDate: "2026-01-06T12:00:00Z",
    quantity: 1,
    unitPrice: 100,
    currency: "USD",
    asset: { id: legacy.id },
  });
  dialog = await search(page, "MSFT");
  await expect(
    dialog.getByRole("group", { name: "Holdings" }).getByRole("option", { name: /XNYS/ }),
  ).toContainText("In your portfolio");
});

test("an explicit provider instrument alias opens the original security without creating a listing twin", async ({
  page,
}) => {
  await completeOnboardingIfNeeded(page);
  const original = await api<Asset>(page, "POST", "/assets", {
    kind: "INVESTMENT",
    displayCode: "TSLA",
    name: "Synthetic saved instrument",
    isActive: true,
    quoteMode: "MARKET",
    quoteCcy: "USD",
    instrumentType: "EQUITY",
    instrumentSymbol: "TSLA",
    instrumentExchangeMic: "XNYS",
    providerConfig: { overrides: { YAHOO: { type: "equity_symbol", symbol: "TSLA" } } },
  });
  await gotoAppPath(page, "/holdings");
  const before = await assets(page);
  const dialog = await search(page, "Tesla");
  await dialog.getByRole("option", { name: /TSLA/ }).last().click();
  await expect(page).toHaveURL(assetUrl(original.id));
  expect(await assets(page)).toEqual(before);
});
