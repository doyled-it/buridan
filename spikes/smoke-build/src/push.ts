import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

/** Show pushes while the app is open, so a foreground receipt is visible and counts as a pass. */
export function installForegroundHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

/** Asks for permission and returns the Expo push token. Throws an Error with a readable message. */
export async function registerForPushAsync(): Promise<string> {
  if (Platform.OS === 'android') {
    // The channel must exist before the permission prompt on Android 13 and later.
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Default',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  const existing = await Notifications.getPermissionsAsync();
  let status = existing.status;
  if (status !== 'granted') {
    status = (await Notifications.requestPermissionsAsync()).status;
  }
  if (status !== 'granted') throw new Error('Notification permission was not granted.');

  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (typeof projectId !== 'string' || projectId === '') {
    throw new Error('EAS project id is not set. Create the EAS project and set EAS_PROJECT_ID (see OWNER-CHECKLIST.md).');
  }
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

export type ReceivedPush = { title: string; at: string };

/**
 * Tapping a notification while the app is killed launches it, and the response listener may not be
 * attached in time. The last response is kept by the native side, so read it once at launch.
 */
export async function readLaunchPush(): Promise<ReceivedPush | null> {
  const response = await Notifications.getLastNotificationResponseAsync();
  if (!response) return null;
  const content = response.notification.request.content;
  return { title: content.title ?? content.body ?? '(no text)', at: new Date().toLocaleTimeString() };
}

export async function clearLaunchPush(): Promise<void> {
  await Notifications.clearLastNotificationResponseAsync();
}

export function subscribeToPushes(onReceived: (p: ReceivedPush) => void): () => void {
  const toPush = (n: Notifications.Notification): ReceivedPush => ({
    title: n.request.content.title ?? n.request.content.body ?? '(no text)',
    at: new Date().toLocaleTimeString(),
  });
  const received = Notifications.addNotificationReceivedListener((n) => onReceived(toPush(n)));
  const tapped = Notifications.addNotificationResponseReceivedListener((r) => onReceived(toPush(r.notification)));
  return () => {
    received.remove();
    tapped.remove();
  };
}
