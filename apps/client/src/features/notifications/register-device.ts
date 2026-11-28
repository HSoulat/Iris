import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { studentClient } from '../bookings/api';

const DEVICE_ID_KEY = 'iris.pushDeviceId';

/**
 * Ask for push permission and register this device's native token. The token is sent once
 * over TLS and never logged; only the server-assigned device ID is kept locally.
 */
export async function registerForPush(): Promise<'registered' | 'denied' | 'unsupported'> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    return 'unsupported'; // v1 does not use web push.
  }
  const current = await Notifications.getPermissionsAsync();
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
  if (!permission.granted) {
    return 'denied';
  }
  const token = await Notifications.getDevicePushTokenAsync();
  const device = await studentClient().registerDevice(Platform.OS, String(token.data));
  await SecureStore.setItemAsync(DEVICE_ID_KEY, device.id);
  return 'registered';
}

/** Revoke this device's registration, e.g. on sign-out. */
export async function unregisterForPush(): Promise<void> {
  const deviceId = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (!deviceId) {
    return;
  }
  try {
    await studentClient().revokeDevice(deviceId);
  } finally {
    await SecureStore.deleteItemAsync(DEVICE_ID_KEY);
  }
}
