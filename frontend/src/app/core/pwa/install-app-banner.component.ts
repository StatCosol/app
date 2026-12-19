import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { TranslatePipe } from '../i18n/i18n.pipes';
import { INSTALL_DISMISSED_KEY, appInstalled, installPrompt, isStandalone } from './pwa';

const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

function snoozedUntilLater(): boolean {
  try {
    const at = Number(localStorage.getItem(INSTALL_DISMISSED_KEY) || '0');
    return at > 0 && Date.now() - at < SNOOZE_MS;
  } catch {
    return false;
  }
}

function isIos(): boolean {
  try {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

/** "Install app" card shown on ESS when the browser allows installing. */
@Component({
  selector: 'app-install-app-banner',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <section class="install-card" role="region" [attr.aria-label]="'Install app' | t">
        <img src="icons/icon-192.png" alt="" width="40" height="40" />
        <div class="install-text">
          <strong>{{ 'Install the Employee Desk app' | t }}</strong>
          @if (iosHint()) {
            <span>{{ 'On iPhone: tap Share, then “Add to Home Screen”.' | t }}</span>
          } @else {
            <span>{{ 'Open attendance, leave and payslips from your home screen.' | t }}</span>
          }
        </div>
        <div class="install-actions">
          @if (!iosHint()) {
            <button type="button" class="install-btn" (click)="install()">{{ 'Install app' | t }}</button>
          }
          <button type="button" class="later-btn" (click)="dismiss()">{{ 'Not now' | t }}</button>
        </div>
      </section>
    }
  `,
  styles: [`
    .install-card { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 0 0 16px; padding: 12px 14px;
      background: #eef2ff; border: 1px solid #c7d2fe; border-radius: 14px; color: #1e1b4b; }
    .install-card img { border-radius: 10px; flex-shrink: 0; }
    .install-text { flex: 1 1 200px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .install-text strong { font-size: 14px; }
    .install-text span { font-size: 13px; color: #3730a3; }
    .install-actions { display: flex; gap: 8px; }
    .install-btn, .later-btn { min-height: 40px; padding: 0 16px; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer; }
    .install-btn { background: #4f46e5; color: #fff; border: 0; }
    .later-btn { background: transparent; color: #3730a3; border: 1px solid #a5b4fc; }
  `],
})
export class InstallAppBannerComponent {
  private readonly dismissed = signal(snoozedUntilLater() || isStandalone());
  readonly iosHint = signal(isIos());
  readonly visible = computed(
    () => !this.dismissed() && !appInstalled() && (installPrompt() !== null || this.iosHint()),
  );

  async install(): Promise<void> {
    const prompt = installPrompt();
    if (!prompt) return;
    installPrompt.set(null); // the event can only be used once
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome !== 'accepted') this.dismiss();
    } catch {
      /* browser refused: keep the page usable */
    }
  }

  dismiss(): void {
    this.dismissed.set(true);
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, String(Date.now()));
    } catch {
      /* storage disabled */
    }
  }
}
