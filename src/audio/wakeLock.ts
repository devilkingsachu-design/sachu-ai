/**
 * Screen Wake Lock helper so Android/mobile displays stay awake while Sac AI is active.
 */
export class ScreenWakeLockManager {
  private sentinel: WakeLockSentinel | null = null;
  private active = false;

  private readonly onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && this.active) {
      void this.acquire();
    }
  };

  private readonly onSentinelRelease = () => {
    this.sentinel = null;
  };

  async enable(): Promise<void> {
    this.active = true;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    await this.acquire();
  }

  async disable(): Promise<void> {
    this.active = false;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    if (this.sentinel) {
      const current = this.sentinel;
      this.sentinel = null;
      current.removeEventListener('release', this.onSentinelRelease);
      try {
        if (!current.released) {
          await current.release();
        }
      } catch {
        // ignore release error
      }
    }
  }

  private async acquire(): Promise<void> {
    if (this.sentinel && !this.sentinel.released) return;
    if (!('wakeLock' in navigator) || typeof navigator.wakeLock?.request !== 'function') return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (!this.active) {
        await sentinel.release();
        return;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener('release', this.onSentinelRelease);
    } catch {
      // Browser may block wake lock when tab is backgrounded or low-battery mode is on.
    }
  }
}
