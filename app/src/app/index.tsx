import { clamp } from '@buridan/core';
import { Link } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

// Placeholder route. It only proves the toolchain: the app renders, and
// @buridan/core resolves through the pnpm workspace in tsc, Jest and Metro.
export default function Index() {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Buridan</Text>
      <Text>{`Core check: ${clamp(5, 1, 3)}`}</Text>
      {/* Only a build made with the flag has the route; elsewhere Metro folds this branch away. */}
      {process.env.EXPO_PUBLIC_RUNTIME_CHECK === '1' ? (
        <Link href="/runtime-check">Runtime check</Link>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 32, fontWeight: '600' },
});
