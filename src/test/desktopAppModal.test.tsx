import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DesktopAppModal } from '../components/DesktopAppModal';
import { WelcomeScreen } from '../components/WelcomeScreen';
import { DesktopAppInfo, DesktopBridgeApi } from '../types/desktop';

function makeDesktopInfo(overrides?: Partial<DesktopAppInfo>): DesktopAppInfo {
  return {
    appName: 'Check-in',
    appVersion: '1.1.0',
    platform: 'win32',
    installMode: 'installed',
    exePath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\Check-in\\Check-in.exe',
    desktopShortcutExists: false,
    startMenuShortcutExists: false,
    desktopShortcutPath: 'C:\\Users\\Test\\Desktop\\Check-in.lnk',
    startMenuShortcutPath:
      'C:\\Users\\Test\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Check-in.lnk',
    isMaximized: false,
    isFullScreen: false,
    prefs: {
      alwaysOnTop: false,
      minimizeToTray: false,
      launchAtLogin: false,
    },
    ...overrides,
  };
}

describe('Windows Native App & Shortcuts Integration', () => {
  const originalDesktopBridge = window.desktopBridge;

  afterEach(() => {
    window.desktopBridge = originalDesktopBridge;
    vi.restoreAllMocks();
  });

  it('shows quick shortcut creation button on WelcomeScreen when Windows shortcuts are missing', () => {
    const onQuickCreate = vi.fn();
    render(
      <WelcomeScreen
        onCreateSession={() => {}}
        onResumeSession={() => {}}
        onTrySyntheticDemo={() => {}}
        savedSession={null}
        onOpenPrivacySettings={() => {}}
        desktopInfo={makeDesktopInfo({ desktopShortcutExists: false })}
        onQuickCreateShortcuts={onQuickCreate}
      />
    );

    const btn = screen.getByRole('button', {
      name: /Create Desktop & Start Menu Shortcuts/i,
    });
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);
    expect(onQuickCreate).toHaveBeenCalledTimes(1);
  });

  it('creates Desktop and Start Menu shortcuts and updates Windows kiosk preferences in DesktopAppModal', async () => {
    let currentInfo = makeDesktopInfo();

    const createShortcut = vi.fn(async (loc: 'desktop' | 'startMenu') => {
      currentInfo = {
        ...currentInfo,
        desktopShortcutExists: loc === 'desktop' ? true : currentInfo.desktopShortcutExists,
        startMenuShortcutExists: loc === 'startMenu' ? true : currentInfo.startMenuShortcutExists,
      };
      return {
        ok: true,
        location: loc,
        shortcutPath:
          loc === 'desktop'
            ? currentInfo.desktopShortcutPath
            : currentInfo.startMenuShortcutPath,
        appInfo: currentInfo,
      };
    });

    const updateDesktopPrefs = vi.fn(async (prefs) => {
      currentInfo = {
        ...currentInfo,
        prefs: { ...currentInfo.prefs, ...prefs },
      };
      return currentInfo;
    });

    window.desktopBridge = {
      isDesktop: true,
      platform: 'win32',
      appVersion: '1.1.0',
      getDesktopAppInfo: vi.fn(async () => currentInfo),
      createShortcut,
      createAllShortcuts: vi.fn(),
      updateDesktopPrefs,
      toggleFullScreen: vi.fn(async () => ({ ...currentInfo, isFullScreen: true })),
    } as unknown as DesktopBridgeApi;

    let latestInfo = currentInfo;
    const { rerender } = render(
      <DesktopAppModal
        desktopInfo={latestInfo}
        onDesktopInfoChange={(info) => {
          latestInfo = info;
        }}
        pwaInstallPrompt={null}
        onTriggerPwaInstall={async () => {}}
        onClose={() => {}}
      />
    );

    expect(screen.getByText(/Windows App & Shortcuts/i)).toBeInTheDocument();

    // Create Desktop Shortcut
    fireEvent.click(screen.getByRole('button', { name: /Create Desktop Shortcut/i }));
    await waitFor(() => {
      expect(createShortcut).toHaveBeenCalledWith('desktop');
    });

    rerender(
      <DesktopAppModal
        desktopInfo={latestInfo}
        onDesktopInfoChange={(info) => {
          latestInfo = info;
        }}
        pwaInstallPrompt={null}
        onTriggerPwaInstall={async () => {}}
        onClose={() => {}}
      />
    );

    expect(
      screen.getByRole('button', { name: /Refresh Desktop Shortcut/i })
    ).toBeInTheDocument();

    // Toggle Always on Top preference
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);
    await waitFor(() => {
      expect(updateDesktopPrefs).toHaveBeenCalledWith({ alwaysOnTop: true });
    });
  });
});
