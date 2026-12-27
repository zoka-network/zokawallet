import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CoreState, OpenWallet } from "../core/wallet-core";
import type { WalletClient } from "../worker/client";
import { App } from "./App";
import { WalletProvider } from "./context";

const PHRASE = Array.from({ length: 24 }, (_, i) => `word${i + 1}`).join(" ");

function openWallet(change: Partial<OpenWallet> = {}): OpenWallet {
  return {
    id: "a",
    name: "Main",
    address: "zqtest2" + "F".repeat(1700),
    short: "zqtest2short",
    published: true,
    publishing: false,
    height: 4437,
    tip: 4437,
    verified: 4414,
    inSync: true,
    spendable: 5_019_799_999_600,
    immature: 0,
    reserved: 0,
    maxSendable: 5_019_799_000_000,
    pending: null,
    unsent: null,
    extra: [],
    canAddAddress: true,
    history: [],
    ...change,
  };
}

function base(phase: CoreState["phase"], wallet: OpenWallet | null = null): CoreState {
  return {
    phase,
    wallets: wallet ? [{ id: wallet.id, name: wallet.name }] : [],
    wallet,
    damaged: null,
    sync: { state: "idle" },
    network: { height: 4437, hashrate: 959, checkpoint: 4414, targetSecs: 120, seen: 0 },
    busy: null,
  };
}

/** The Worker's side, played by the test. */
function fakeClient(initial: CoreState) {
  let state = initial;
  const listeners = new Set<(s: CoreState) => void>();
  const set = (next: CoreState) => {
    state = next;
    listeners.forEach((l) => l(next));
    return next;
  };
  const calls: string[] = [];
  const client: WalletClient = {
    current: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    fatal: () => null,
    init: async () => state,
    newPhrase: async () => PHRASE,
    validPhrase: async (p) => p === PHRASE,
    create: async (password, name, phrase, addresses) => {
      calls.push(`create:${password}:${name}:${phrase === PHRASE}:${addresses ?? 1}`);
      return set(base("open", openWallet({ name: name || "Wallet" })));
    },
    unlock: async (password) => {
      calls.push(`unlock:${password}`);
      if (password !== "the right password") throw new Error("Wrong password");
      return set(base("open", openWallet()));
    },
    lock: async () => set(base("locked")),
    addWallet: async (name, phrase, addresses) => {
      calls.push(`addWallet:${name}:${phrase === PHRASE}:${addresses ?? 1}`);
      return state;
    },
    switchWallet: async () => state,
    renameWallet: async () => state,
    removeWallet: async () => state,
    forgetAll: async () => set(base("empty")),
    revealPhrase: async () => PHRASE,
    viewKey: async () => { calls.push("viewKey"); return "zqtestview2key"; },
    addAddress: async () => { calls.push("addAddress"); return state; },
    incomingViewKey: async () => { calls.push("incomingViewKey"); return "zqtestviewin2key"; },
    changePassword: async () => undefined,
    resolve: async (text) => {
      if (!text.startsWith("zqtest2")) throw new Error("That is not a Zoka Quantic Testnet address");
      return { full: "zqtest2" + "B".repeat(1700), short: text, shown: text, idInput: text };
    },
    quote: async (amount) => (amount > 10_000_000_000_000n ? { enough: false, reason: "not enough ZKA" } : { enough: true, fee_atoms: 100, inputs: 1 }),
    send: async () => ({ txid: "ab".repeat(32), amount_atoms: 1_500_000, fee_atoms: 100, expiry: 4457, delivered: true }),
    resubmit: async () => true,
    cancelUnsent: async () => state,
    readAgain: async () => { calls.push("readAgain"); return state; },
    qr: async () => new Uint8Array([21, ...new Array(441).fill(1)]),
    refresh: async () => undefined,
  };
  return { client, calls, set };
}

const section = (name: string) => within(screen.getByRole("navigation", { name: "Wallet sections" })).getByRole("button", { name });

function renderApp(state: CoreState) {
  const fake = fakeClient(state);
  render(
    <WalletProvider client={fake.client}>
      <App />
    </WalletProvider>,
  );
  return fake;
}

describe("the wallet's pages", () => {
  it("creates a wallet: words, three of them back, a password", async () => {
    const { calls } = renderApp(base("empty"));
    fireEvent.click(await screen.findByRole("button", { name: "Create a wallet" }));
    const words = await screen.findByRole("list", { name: "Recovery words" });
    expect(words.querySelectorAll("li")).toHaveLength(24);
    const next = screen.getByRole("button", { name: "Continue" });
    expect(next).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(next);

    const asked = await screen.findAllByLabelText(/^Word \d+$/);
    expect(asked).toHaveLength(3);
    const position = (input: HTMLElement) => Number(input.closest(".field")!.querySelector("label")!.textContent!.replace("Word ", ""));
    for (const input of asked) fireEvent.change(input, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
    for (const input of asked) fireEvent.change(input, { target: { value: `word${position(input)}` } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    fireEvent.change(await screen.findByLabelText("Wallet name"), { target: { value: "Savings" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "short" } });
    expect(screen.getByText("At least 10 characters")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a long password" } });
    fireEvent.change(screen.getByLabelText("Repeat the password"), { target: { value: "a long password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create wallet" }));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    expect(calls).toEqual(["create:a long password:Savings:true:1"]);
  });

  it("restores a wallet with the addresses its words gave out (bug bounty, 26/12/2026)", async () => {
    const { calls } = renderApp(base("empty"));
    fireEvent.click(await screen.findByRole("button", { name: "Restore with 24 words" }));
    fireEvent.change(screen.getByLabelText("Recovery words"), { target: { value: PHRASE } });
    const count = screen.getByRole("radiogroup", { name: "Addresses used" });
    expect(within(count).getAllByRole("radio")).toHaveLength(8);
    expect(within(count).getByRole("radio", { name: "1 address" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/payments to each are read from the start/)).toBeInTheDocument();
    fireEvent.click(within(count).getByRole("radio", { name: "3 addresses" }));
    expect(within(count).getByRole("radio", { name: "3 addresses" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "a long password" } });
    fireEvent.change(screen.getByLabelText("Repeat the password"), { target: { value: "a long password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create wallet" }));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    expect(calls).toEqual(["create:a long password::true:3"]);
  });

  it("restores another wallet from Settings with its addresses", async () => {
    const fake = renderApp(base("open", openWallet()));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a wallet" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a wallet" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore with 24 words" }));
    fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Recovery words"), { target: { value: PHRASE } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("radio", { name: "2 addresses" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add wallet" }));
    await waitFor(() => expect(fake.calls).toContain("addWallet:Wallet 2:true:2"));
  });

  it("unlocks, and says so when the password is wrong", async () => {
    renderApp(base("locked"));
    const field = await screen.findByLabelText("Password");
    fireEvent.change(field, { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password");
    fireEvent.change(field, { target: { value: "the right password" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("5,019,799.9996")).toBeInTheDocument();
  });

  it("shows the balance with what waits, and five sections", async () => {
    renderApp(base("open", openWallet({ reserved: 4_983_022_999_600, spendable: 36_776_999_800, pending: { txid: "cd".repeat(32), expiry: 4450 } })));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("5,019,799.9994");
    expect(screen.getByText(/in a payment waiting for a block/)).toBeInTheDocument();
    expect(screen.getByText("4,983,022.9996 ZKA")).toBeInTheDocument();
    const tabs = screen.getByRole("navigation", { name: "Wallet sections" });
    expect([...tabs.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Overview", "Send", "Receive", "Activity", "Settings"]);
    expect(section("Overview")).toHaveAttribute("aria-current", "page");
  });

  it("says what it checked of the chain and what it takes on trust (bug bounty, 26/12/2026)", async () => {
    renderApp(base("open", openWallet()));
    const note = (await screen.findByText(/^Up to block #4,414, what this browser read matches the latest checkpoint/)).closest("p")!;
    expect(note).toHaveTextContent(
      "The 23 blocks after it are taken on trust from the node this wallet reads: this browser does not check proof of work. A payment built on a wrong chain is refused by the network.",
    );
    expect(document.body).not.toHaveTextContent(/checked by their work/);
  });

  it("one block past the checkpoint is one block, not one blocks", async () => {
    renderApp(base("open", openWallet({ verified: 4436 })));
    const note = (await screen.findByText(/^Up to block #4,436, what this browser read/)).closest("p")!;
    expect(note).toHaveTextContent("The 1 block after it is taken on trust from the node this wallet reads");
  });

  it("before any checkpoint, says it all is the node's word", async () => {
    renderApp(base("open", openWallet({ verified: 0 })));
    const note = (await screen.findByText(/^No checkpoint the Zoka team signed covers what this browser read yet\./)).closest("p")!;
    expect(note).toHaveTextContent("Until one does, it is taken on trust from the node this wallet reads: this browser does not check proof of work.");
  });

  it("lists the latest payments on the overview and opens one", async () => {
    const history = [
      { txid: "11".repeat(32), height: 4430, timestamp: 1_762_000_000, kind: "received" as const, amount_atoms: 7_000_000, fee_atoms: 0, memo: "from the web", confirmations: 8 },
      { txid: "22".repeat(32), height: 4400, timestamp: 1_761_990_000, kind: "sent" as const, amount_atoms: 2_000_000, fee_atoms: 100, memo: "", confirmations: 38 },
    ];
    renderApp(base("open", openWallet({ history })));
    const payments = await screen.findByRole("list", { name: "Payments" });
    expect(within(payments).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(within(payments).getByText("from the web"));
    const dialog = await screen.findByRole("dialog", { name: "Received" });
    expect(within(dialog).getByText("11".repeat(32))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("changes wallets from the menu, and adds one from there", async () => {
    const fake = renderApp({ ...base("open", openWallet()), wallets: [{ id: "a", name: "Main" }, { id: "b", name: "Savings" }] });
    const switched: string[] = [];
    fake.client.switchWallet = async (id) => {
      switched.push(id);
      return fake.client.current()!;
    };
    fireEvent.click(await screen.findByRole("button", { name: "Wallet Main. Change wallet" }));
    const menu = screen.getByRole("menu", { name: "Wallets" });
    expect(within(menu).getByRole("menuitemradio", { name: "Main" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Savings" }));
    await waitFor(() => expect(switched).toEqual(["b"]));
    fireEvent.click(screen.getByRole("button", { name: "Wallet Main. Change wallet" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add a wallet" }));
    expect(await screen.findByRole("dialog", { name: "Add a wallet" })).toBeInTheDocument();
    expect(section("Settings")).toHaveAttribute("aria-current", "page");
  });

  it("shows the recovery words in a window, after the password", async () => {
    renderApp(base("open", openWallet()));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(within(screen.getByText("Recovery words").closest("li")!).getByRole("button", { name: "Show" }));
    const dialog = await screen.findByRole("dialog", { name: "Recovery words" });
    fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "the right password" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Show the words" }));
    expect((await within(dialog).findByRole("list", { name: "Recovery words" })).querySelectorAll("li")).toHaveLength(24);
  });

  it("checks a payment before proving it", async () => {
    renderApp(base("open", openWallet()));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    fireEvent.click(section("Send"));
    const to = screen.getByLabelText("To");
    const amount = screen.getByLabelText("Amount");
    fireEvent.change(to, { target: { value: "nonsense" } });
    fireEvent.change(amount, { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("That is not a Zoka Quantic Testnet address")).toBeInTheDocument();

    fireEvent.change(to, { target: { value: "zqtest2bob" } });
    fireEvent.change(amount, { target: { value: "1.0000001" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("ZKA has 6 decimals at most")).toBeInTheDocument();

    // A thousands separator is not guessed (bug bounty, 26/12/2026).
    fireEvent.change(amount, { target: { value: "1 000" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Write the amount without spaces or thousands separators")).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "1,000" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/^Write it without a thousands separator: 1000\./)).toBeInTheDocument();

    // A decimal comma, as a phone keyboard in Spanish types it: one and a half.
    fireEvent.change(amount, { target: { value: "1,5" } });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText("Total")).toBeInTheDocument();
    expect(screen.getByText("1.5001 ZKA")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send 1.50 ZKA" }));
    expect(await screen.findByText("Payment sent")).toBeInTheDocument();
    expect(screen.getByText("ab".repeat(32))).toBeInTheDocument();
  });

  it("says a payment of unknown outcome keeps its coins until it can no longer be mined", async () => {
    const fake = renderApp(base("open", openWallet({ unsent: "cd".repeat(32), pending: { txid: "cd".repeat(32), expiry: 4450 }, reserved: 1_000_200 })));
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("the network has not confirmed receiving it: it may have");
    expect(banner).toHaveTextContent("until they come back at block #4,450");
    expect(within(banner).queryByRole("button", { name: "Cancel it" })).not.toBeInTheDocument();
    let resubmits = 0;
    fake.client.resubmit = async () => (resubmits++, false);
    fireEvent.click(within(banner).getByRole("button", { name: "Send again" }));
    expect(await within(banner).findByText("The network has not confirmed it yet. Try again in a while.")).toBeInTheDocument();
    expect(resubmits).toBe(1);
    let stopped = 0;
    fake.client.cancelUnsent = async () => (stopped++, fake.client.current()!);
    fireEvent.click(within(banner).getByRole("button", { name: "Stop trying" }));
    await waitFor(() => expect(stopped).toBe(1));
  });

  it("shows a wallet whose saved state cannot be read, and reads the chain again only when asked", async () => {
    const fake = renderApp({
      ...base("damaged"),
      wallets: [{ id: "a", name: "Main" }, { id: "b", name: "Savings" }],
      damaged: { id: "a", name: "Main", reason: "It cannot be decrypted: this browser's storage changed or damaged it." },
    });
    expect(await screen.findByRole("heading", { name: "This wallet’s saved state cannot be read" })).toBeInTheDocument();
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent("for Main cannot be read. It cannot be decrypted");
    expect(screen.getByRole("button", { name: "Open Savings" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Read the chain again" }));
    const dialog = await screen.findByRole("dialog", { name: "Read the chain again?" });
    expect(fake.calls).not.toContain("readAgain");
    fireEvent.click(within(dialog).getByRole("button", { name: "Read it again" }));
    await waitFor(() => expect(fake.calls).toContain("readAgain"));
  });

  it("will not start a payment while the last one waits", async () => {
    renderApp(base("open", openWallet({ pending: { txid: "cd".repeat(32), expiry: 4450 } })));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    fireEvent.click(section("Send"));
    expect(screen.getByRole("status")).toHaveTextContent("waiting for a block");
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
  });

  it("shares the short address with its QR, and the full one on request", async () => {
    renderApp(base("open", openWallet()));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    fireEvent.click(section("Receive"));
    expect(await screen.findByRole("img", { name: "QR code of your short address" })).toBeInTheDocument();
    expect(screen.getByText("zqtest2short")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Full address/ }));
    expect(screen.getByRole("button", { name: "Copy full address" })).toBeInTheDocument();
  });

  it("after adding an address to a wallet that read the chain, offers to read it again", async () => {
    const fake = renderApp(base("open", openWallet()));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    fireEvent.click(section("Receive"));
    fake.client.addAddress = async () =>
      fake.set(base("open", openWallet({ extra: [{ index: 1, full: "zqtest2" + "E".repeat(1700), short: "zqtest2second", published: false }] })));
    fireEvent.click(screen.getByRole("button", { name: "New address" }));
    const notice = await screen.findByText(/^Address #1 is read from now on\. If these words gave it out before/);
    expect(notice).toHaveTextContent("appear only after reading the chain again from the start");
    fireEvent.click(screen.getByRole("button", { name: "Read the chain again" }));
    await waitFor(() => expect(fake.calls).toContain("readAgain"));
  });

  it("lists the other addresses, shows one's QR and adds another", async () => {
    const extra = [{ index: 1, full: "zqtest2" + "E".repeat(1700), short: "zqtest2second", published: false }];
    const fake = renderApp(base("open", openWallet({ extra })));
    await screen.findByRole("navigation", { name: "Wallet sections" });
    fireEvent.click(section("Receive"));
    expect(await screen.findByText("zqtest2second")).toBeInTheDocument();
    expect(screen.getByText("activating…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "#1" }));
    expect(await screen.findByRole("img", { name: "QR code of address 1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New address" }));
    await waitFor(() => expect(fake.calls).toContain("addAddress"));
  });

  it("links the same networks as zoka.network, before and after unlocking", async () => {
    const expected = {
      GitHub: "https://github.com/zoka-network",
      "X / Twitter": "https://x.com/zokanetwork",
      Discord: "https://discord.gg/uZRPcNb3m7",
    };
    const check = () => {
      for (const [name, href] of Object.entries(expected)) expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    };
    const fake = renderApp(base("locked"));
    await screen.findByRole("button", { name: "Unlock" });
    check();
    await act(async () => {
      fake.set(base("open", openWallet()));
    });
    await screen.findByRole("navigation", { name: "Wallet sections" });
    check();
  });

  it("links the testnet's other sites in the footer", async () => {
    renderApp(base("locked"));
    await screen.findByRole("button", { name: "Unlock" });
    const footer = screen.getByRole("contentinfo");
    const expected = {
      "zoka.network ↗": "https://zoka.network",
      "ZokaScan ↗": "https://zokascan.cc",
      "Mining pool ↗": "https://testnet-pool.zoka.network",
      "Faucet ↗": "https://faucet.zoka.network",
    };
    for (const [name, href] of Object.entries(expected)) expect(within(footer).getByRole("link", { name })).toHaveAttribute("href", href);
  });

  it("locks from Settings", async () => {
    const fake = renderApp(base("open", openWallet()));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Lock now" }));
    });
    await waitFor(() => expect(fake.client.current()?.phase).toBe("locked"));
    expect(await screen.findByRole("button", { name: "Unlock" })).toBeInTheDocument();
  });

  it("shows incoming access by default and only reveals the full key after choosing it", async () => {
    const fake = renderApp(base("open", openWallet()));
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const setting = screen.getByText("View keys").closest("li")!;
    fireEvent.click(within(setting).getByRole("button", { name: "Show" }));
    expect(await screen.findByText("zqtestviewin2key")).toBeInTheDocument();
    expect(fake.calls).toContain("incomingViewKey");
    expect(fake.calls).not.toContain("viewKey");
    expect(screen.getByRole("radio", { name: "Incoming payments only" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Full history and balance" }));
    expect(screen.queryByText("zqtestviewin2key")).not.toBeInTheDocument();
    expect(await screen.findByText("zqtestview2key")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy full view key" })).toBeInTheDocument();
    await act(async () => { fake.set(base("locked")); });
    expect(screen.queryByText("zqtestview2key")).not.toBeInTheDocument();
  });

  it("does not label a late full key as an incoming key", async () => {
    const fake = renderApp(base("open", openWallet()));
    let revealFull!: (value: string) => void;
    fake.client.viewKey = () => new Promise((resolve) => { revealFull = resolve; });
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(within(screen.getByText("View keys").closest("li")!).getByRole("button", { name: "Show" }));
    await screen.findByText("zqtestviewin2key");
    fireEvent.click(screen.getByRole("radio", { name: "Full history and balance" }));
    fireEvent.click(screen.getByRole("radio", { name: "Incoming payments only" }));
    await act(async () => { revealFull("late-full-key"); });
    expect(await screen.findByText("zqtestviewin2key")).toBeInTheDocument();
    expect(screen.queryByText("late-full-key")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy incoming view key" })).toBeInTheDocument();
  });
});
