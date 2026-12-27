// One tab of this browser holds the wallet open at a time.
//
// Every tab runs its own worker over the same vault. Two open tabs both wrote
// to it, and the last write won: a tab left open from before erased the
// payment reserved in another, and after a password change in one tab the
// other went on sealing with the old key, so the right new password then met
// a vault "damaged" (bug bounty, 26/12/2026). A Web Lock taken on unlock and
// given back on lock leaves a single writer; closing the tab gives it back
// too. A browser without Web Locks works as before.

export interface TabLock {
  /** True when this tab holds the wallet now; false when another tab does. */
  acquire(): Promise<boolean>;
  /** Gives it back. Nothing when this tab does not hold it. */
  release(): Promise<void> | void;
}

interface Locks {
  request(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<void> | void): Promise<unknown>;
}

export function browserTabLock(name = "zoka-wallet-open"): TabLock {
  let giveBack: (() => Promise<void>) | null = null;
  return {
    async acquire() {
      if (giveBack) return true;
      const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
      if (!locks) return true;
      return new Promise<boolean>((resolve, reject) => {
        let done: (() => void) | null = null;
        const held = locks.request(name, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return;
          }
          return new Promise<void>((finish) => {
            done = finish;
            giveBack = async () => {
              giveBack = null;
              done?.();
              await held;
            };
            resolve(true);
          });
        });
        held.catch((error) => {
          giveBack = null;
          reject(error);
        });
      });
    },
    release() {
      return giveBack?.();
    },
  };
}
