// ============================================================
//  🚌 SCHOOL BUS TRACKER — DRIVER APP
//  Built with React Native + Expo + Supabase
//  File: App.js  (single-file, ready for Expo Go)
// ============================================================

import { createClient } from "@supabase/supabase-js";
import * as Location from "expo-location";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Animated,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from "react-native";

// ============================================================
//  🔑  SUPABASE CREDENTIALS — FILL THESE IN BEFORE RUNNING
//  1. Go to https://supabase.com → your project → Settings → API
//  2. Copy "Project URL"  → paste below as SUPABASE_URL
//  3. Copy "anon / public" key → paste below as SUPABASE_ANON_KEY
// ============================================================
const SUPABASE_URL = "https://YOUR_PROJECT_ID.supabase.co"; // ← REPLACE
const SUPABASE_ANON_KEY = "YOUR_ANON_KEY_HERE"; // ← REPLACE

// ============================================================
//  🚌  BUS CONFIGURATION — CHANGE THIS FOR EACH DEVICE/BUS
//  Each bus must have a unique ID that matches a row in the
//  `bus_locations` table in Supabase.
// ============================================================
const BUS_ID = "BUS-001"; // ← REPLACE with your bus identifier

// ============================================================
//  ⏱️  TRACKING INTERVAL — How often GPS sends data (ms)
//  5000 = every 5 seconds  |  10000 = every 10 seconds
// ============================================================
const TRACKING_INTERVAL_MS = 7000; // 7 seconds (safe middle-ground)

// ── Initialize Supabase client ──────────────────────────────
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ============================================================
//  EXPECTED SUPABASE TABLE SCHEMA  (run this SQL in Supabase)
//
//  create table bus_locations (
//    bus_id      text primary key,
//    latitude    float8,
//    longitude   float8,
//    speed       float8,
//    status      text default 'OFFLINE',
//    updated_at  timestamptz default now()
//  );
// ============================================================

export default function App() {
  // ── State ──────────────────────────────────────────────────
  const [isTracking, setIsTracking] = useState(false);
  const [location, setLocation] = useState(null); // current GPS fix
  const [status, setStatus] = useState("OFFLINE"); // OFFLINE | LIVE | EMERGENCY
  const [lastUpdateTime, setLastUpdateTime] = useState(null);
  const [updateCount, setUpdateCount] = useState(0);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [supabaseConnected, setSupabaseConnected] = useState(false);

  // ── Refs (survive re-renders without causing them) ─────────
  const intervalRef = useRef(null); // holds the setInterval ID
  const sosAnim = useRef(new Animated.Value(1)).current; // SOS pulse scale
  const statusAnim = useRef(new Animated.Value(0)).current; // live dot opacity

  // ── On mount: request location permission ─────────────────
  useEffect(() => {
    requestLocationPermission();
    testSupabaseConnection();

    // Start the SOS button pulse animation loop
    Animated.loop(
      Animated.sequence([
        Animated.timing(sosAnim, {
          toValue: 1.06,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(sosAnim, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
      ])
    ).start();

    // Cleanup: stop interval when component unmounts
    return () => stopTrackingInterval();
  }, []);

  // ── Animate the live status dot when tracking changes ──────
  useEffect(() => {
    if (isTracking) {
      Animated.loop(
        Animated.sequence([
          Animated.timing(statusAnim, {
            toValue: 1,
            duration: 600,
            useNativeDriver: true,
          }),
          Animated.timing(statusAnim, {
            toValue: 0.3,
            duration: 600,
            useNativeDriver: true,
          }),
        ])
      ).start();
    } else {
      statusAnim.stopAnimation();
      statusAnim.setValue(1);
    }
  }, [isTracking]);

  // ── Request foreground location permission ─────────────────
  const requestLocationPermission = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === "granted") {
        setPermissionGranted(true);
        setErrorMsg(null);
      } else {
        setPermissionGranted(false);
        setErrorMsg(
          "❌ Location permission denied. Please enable in device settings."
        );
      }
    } catch (e) {
      setErrorMsg("❌ Could not request location permission: " + e.message);
    }
  };

  // ── Ping Supabase to verify credentials are valid ──────────
  const testSupabaseConnection = async () => {
    // A lightweight query — if credentials are wrong this will error
    const { error } = await supabase
      .from("bus_locations")
      .select("bus_id")
      .limit(1);

    if (error) {
      console.warn("Supabase connection test failed:", error.message);
      setSupabaseConnected(false);
    } else {
      setSupabaseConnected(true);
    }
  };

  // ── Get the current GPS position once ─────────────────────
  const getCurrentPosition = async () => {
    const pos = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.BestForNavigation, // highest accuracy
    });
    return pos.coords; // { latitude, longitude, speed, ... }
  };

  // ── Build the Supabase payload ─────────────────────────────
  //  This is the clean JSON object that gets upserted each cycle.
  const buildPayload = (coords, statusValue) => ({
    bus_id: BUS_ID, // identifies which bus row to update
    latitude: coords.latitude,
    longitude: coords.longitude,
    speed: coords.speed !== null ? parseFloat(coords.speed.toFixed(2)) : 0, // m/s from GPS
    status: statusValue, // "LIVE" | "OFFLINE" | "EMERGENCY"
    updated_at: new Date().toISOString(), // ISO 8601 timestamp
  });

  // ── Push location to Supabase ──────────────────────────────
  const pushLocationToSupabase = async (coords, statusValue = "LIVE") => {
    const payload = buildPayload(coords, statusValue);

    // upsert = INSERT if bus_id row doesn't exist, UPDATE if it does
    const { error } = await supabase
      .from("bus_locations")
      .upsert(payload, { onConflict: "bus_id" }); // match on primary key

    if (error) {
      console.error("Supabase upsert error:", error.message);
      throw error; // bubble up so caller can handle
    }

    console.log(`✅ Location pushed [${statusValue}]:`, payload);
    return payload;
  };

  // ── Single heartbeat tick (called by interval) ─────────────
  const heartbeatTick = useCallback(async () => {
    try {
      const coords = await getCurrentPosition();
      setLocation(coords); // update UI

      await pushLocationToSupabase(coords, "LIVE");

      setLastUpdateTime(new Date().toLocaleTimeString());
      setUpdateCount((c) => c + 1);
      setErrorMsg(null);
    } catch (e) {
      console.error("Heartbeat error:", e.message);
      setErrorMsg("⚠️ Update failed: " + e.message);
      // We don't stop tracking on a single failure — GPS glitches happen
    }
  }, []);

  // ── Start the tracking interval ────────────────────────────
  const startTrackingInterval = useCallback(() => {
    // Fire once immediately so there's no 7-second delay at start
    heartbeatTick();
    // Then fire every TRACKING_INTERVAL_MS milliseconds
    intervalRef.current = setInterval(heartbeatTick, TRACKING_INTERVAL_MS);
  }, [heartbeatTick]);

  // ── Stop the tracking interval ─────────────────────────────
  const stopTrackingInterval = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  // ── Handler: START ROUTE button ────────────────────────────
  const handleStartRoute = async () => {
    if (!permissionGranted) {
      Alert.alert(
        "Permission Required",
        "Location access is needed to start tracking. Please enable it in device settings.",
        [{ text: "OK" }]
      );
      return;
    }

    if (!supabaseConnected) {
      Alert.alert(
        "Not Connected",
        "Cannot reach the server. Check your internet connection and Supabase credentials.",
        [{ text: "OK" }]
      );
      return;
    }

    setIsTracking(true);
    setStatus("LIVE");
    setUpdateCount(0);
    setErrorMsg(null);
    startTrackingInterval();
  };

  // ── Handler: END ROUTE button ──────────────────────────────
  const handleEndRoute = () => {
    Alert.alert(
      "End Route?",
      "Are you sure you want to end this route? GPS tracking will stop.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "End Route",
          style: "destructive",
          onPress: async () => {
            stopTrackingInterval();
            setIsTracking(false);
            setStatus("OFFLINE");

            // Push a final OFFLINE status update to Supabase
            try {
              if (location) {
                await pushLocationToSupabase(location, "OFFLINE");
              }
            } catch (e) {
              console.warn("Could not push OFFLINE status:", e.message);
            }
          },
        },
      ]
    );
  };

  // ── Handler: SOS PANIC button ──────────────────────────────
  const handleSOS = () => {
    // Vibrate phone to give tactile feedback (three long bursts)
    Vibration.vibrate([0, 400, 200, 400, 200, 400]);

    Alert.alert(
      "🚨 SEND SOS ALERT?",
      "This will immediately notify dispatch with your current location and mark this bus as EMERGENCY.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "SEND SOS NOW",
          style: "destructive",
          onPress: async () => {
            try {
              // Get the freshest GPS fix possible
              const coords = await getCurrentPosition();
              setLocation(coords);

              // Push EMERGENCY status immediately — this overrides the regular interval
              await pushLocationToSupabase(coords, "EMERGENCY");

              setStatus("EMERGENCY");
              setLastUpdateTime(new Date().toLocaleTimeString());

              Alert.alert(
                "✅ SOS SENT",
                "Emergency alert has been sent to dispatch. Help is on the way.",
                [{ text: "OK" }]
              );
            } catch (e) {
              Alert.alert(
                "❌ SOS Failed",
                "Could not send alert: " +
                  e.message +
                  "\n\nCall dispatch directly!",
                [{ text: "OK" }]
              );
            }
          },
        },
      ]
    );
  };

  // ── Helpers for rendering ──────────────────────────────────
  const getStatusConfig = () => {
    switch (status) {
      case "LIVE":
        return { label: "🟢  LIVE ON ROUTE", color: "#00C853", bg: "#003300" };
      case "EMERGENCY":
        return { label: "🚨  EMERGENCY", color: "#FF1744", bg: "#330000" };
      default:
        return { label: "🔴  OFFLINE", color: "#9E9E9E", bg: "#1a1a1a" };
    }
  };

  const statusConfig = getStatusConfig();

  const formatCoord = (val) =>
    val !== null && val !== undefined ? val.toFixed(6) : "—";

  const formatSpeed = (val) => {
    if (val === null || val === undefined) return "— km/h";
    const kmh = (val * 3.6).toFixed(1); // convert m/s → km/h
    return `${kmh} km/h`;
  };

  // ============================================================
  //  RENDER
  // ============================================================
  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" backgroundColor="#0A0A0A" />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Header ── */}
        <View style={styles.header}>
          <Text style={styles.headerEmoji}>🚌</Text>
          <Text style={styles.headerTitle}>BUS TRACKER</Text>
          <Text style={styles.busId}>{BUS_ID}</Text>
        </View>

        {/* ── Status Banner ── */}
        <View style={[styles.statusBanner, { backgroundColor: statusConfig.bg }]}>
          <Animated.View
            style={[
              styles.statusDot,
              {
                backgroundColor: statusConfig.color,
                opacity: isTracking ? statusAnim : 1,
              },
            ]}
          />
          <Text style={[styles.statusLabel, { color: statusConfig.color }]}>
            {statusConfig.label}
          </Text>
        </View>

        {/* ── GPS Coordinates Display ── */}
        <View style={styles.coordsCard}>
          <Text style={styles.coordsTitle}>📍 CURRENT POSITION</Text>

          <View style={styles.coordsRow}>
            <View style={styles.coordItem}>
              <Text style={styles.coordLabel}>LATITUDE</Text>
              <Text style={styles.coordValue}>
                {formatCoord(location?.latitude)}
              </Text>
            </View>
            <View style={styles.coordDivider} />
            <View style={styles.coordItem}>
              <Text style={styles.coordLabel}>LONGITUDE</Text>
              <Text style={styles.coordValue}>
                {formatCoord(location?.longitude)}
              </Text>
            </View>
          </View>

          <View style={styles.speedRow}>
            <Text style={styles.speedLabel}>SPEED  </Text>
            <Text style={styles.speedValue}>
              {formatSpeed(location?.speed)}
            </Text>
          </View>

          {lastUpdateTime && (
            <Text style={styles.lastUpdate}>
              Last update: {lastUpdateTime}  •  {updateCount} total
            </Text>
          )}
        </View>

        {/* ── Connection / Permission Warnings ── */}
        {!permissionGranted && (
          <View style={styles.warningBox}>
            <Text style={styles.warningText}>
              ⚠️  Location permission not granted.{"\n"}Tap below to retry.
            </Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={requestLocationPermission}
            >
              <Text style={styles.retryBtnText}>REQUEST PERMISSION</Text>
            </TouchableOpacity>
          </View>
        )}

        {!supabaseConnected && (
          <View style={styles.warningBox}>
            <Text style={styles.warningText}>
              ⚠️  Cannot reach server.{"\n"}Check credentials & internet.
            </Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={testSupabaseConnection}
            >
              <Text style={styles.retryBtnText}>RETRY CONNECTION</Text>
            </TouchableOpacity>
          </View>
        )}

        {errorMsg && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        )}

        {/* ── START / END ROUTE Button ── */}
        {!isTracking ? (
          <TouchableOpacity
            style={[
              styles.startBtn,
              (!permissionGranted || !supabaseConnected) &&
                styles.btnDisabled,
            ]}
            onPress={handleStartRoute}
            activeOpacity={0.85}
          >
            <Text style={styles.startBtnEmoji}>▶</Text>
            <Text style={styles.startBtnText}>START ROUTE</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.endBtn}
            onPress={handleEndRoute}
            activeOpacity={0.85}
          >
            <Text style={styles.endBtnEmoji}>⏹</Text>
            <Text style={styles.endBtnText}>END ROUTE</Text>
          </TouchableOpacity>
        )}

        {/* ── SOS PANIC Button ── */}
        <Animated.View style={{ transform: [{ scale: sosAnim }] }}>
          <TouchableOpacity
            style={styles.sosBtn}
            onPress={handleSOS}
            activeOpacity={0.8}
          >
            <Text style={styles.sosBtnEmoji}>🚨</Text>
            <Text style={styles.sosBtnText}>SOS PANIC</Text>
            <Text style={styles.sosBtnSub}>PRESS IN EMERGENCY</Text>
          </TouchableOpacity>
        </Animated.View>

        {/* ── Footer ── */}
        <Text style={styles.footer}>
          Sending every {TRACKING_INTERVAL_MS / 1000}s  •  Supabase:{" "}
          {supabaseConnected ? "✅ Connected" : "❌ Offline"}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

// ============================================================
//  STYLES
// ============================================================
const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#0A0A0A",
  },
  scroll: {
    padding: 20,
    paddingBottom: 40,
    alignItems: "center",
  },

  // Header
  header: {
    alignItems: "center",
    marginBottom: 20,
    marginTop: 8,
  },
  headerEmoji: {
    fontSize: 48,
    marginBottom: 4,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: "900",
    color: "#FFFFFF",
    letterSpacing: 6,
  },
  busId: {
    fontSize: 14,
    color: "#FFC107",
    fontWeight: "700",
    letterSpacing: 3,
    marginTop: 4,
  },

  // Status Banner
  statusBanner: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 20,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "#2a2a2a",
  },
  statusDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    marginRight: 12,
  },
  statusLabel: {
    fontSize: 20,
    fontWeight: "800",
    letterSpacing: 2,
  },

  // Coordinates Card
  coordsCard: {
    width: "100%",
    backgroundColor: "#141414",
    borderRadius: 16,
    padding: 20,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "#2a2a2a",
  },
  coordsTitle: {
    color: "#888",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 3,
    marginBottom: 16,
  },
  coordsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  coordItem: {
    flex: 1,
    alignItems: "center",
  },
  coordDivider: {
    width: 1,
    backgroundColor: "#2a2a2a",
    marginHorizontal: 8,
  },
  coordLabel: {
    color: "#666",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 2,
    marginBottom: 4,
  },
  coordValue: {
    color: "#00E5FF",
    fontSize: 17,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  speedRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#2a2a2a",
  },
  speedLabel: {
    color: "#666",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 2,
  },
  speedValue: {
    color: "#69FF47",
    fontSize: 22,
    fontWeight: "800",
  },
  lastUpdate: {
    color: "#555",
    fontSize: 11,
    marginTop: 10,
    textAlign: "center",
  },

  // Warning / Error boxes
  warningBox: {
    width: "100%",
    backgroundColor: "#1a1200",
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#FFC107",
    alignItems: "center",
  },
  warningText: {
    color: "#FFC107",
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
    marginBottom: 10,
  },
  retryBtn: {
    backgroundColor: "#FFC107",
    borderRadius: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  retryBtnText: {
    color: "#000",
    fontWeight: "800",
    fontSize: 13,
    letterSpacing: 1,
  },
  errorBox: {
    width: "100%",
    backgroundColor: "#1a0000",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#FF5252",
  },
  errorText: {
    color: "#FF5252",
    fontSize: 13,
    textAlign: "center",
  },

  // START Button
  startBtn: {
    width: "100%",
    backgroundColor: "#00C853",
    borderRadius: 20,
    paddingVertical: 28,
    alignItems: "center",
    marginBottom: 16,
    shadowColor: "#00C853",
    shadowOpacity: 0.5,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  btnDisabled: {
    opacity: 0.4,
  },
  startBtnEmoji: {
    fontSize: 32,
    color: "#000",
  },
  startBtnText: {
    color: "#000",
    fontSize: 26,
    fontWeight: "900",
    letterSpacing: 4,
    marginTop: 4,
  },

  // END Button
  endBtn: {
    width: "100%",
    backgroundColor: "#263238",
    borderRadius: 20,
    paddingVertical: 22,
    alignItems: "center",
    marginBottom: 16,
    borderWidth: 2,
    borderColor: "#546E7A",
  },
  endBtnEmoji: {
    fontSize: 28,
    color: "#B0BEC5",
  },
  endBtnText: {
    color: "#B0BEC5",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 4,
    marginTop: 4,
  },

  // SOS Button
  sosBtn: {
    width: "100%",
    backgroundColor: "#B71C1C",
    borderRadius: 20,
    paddingVertical: 28,
    alignItems: "center",
    marginBottom: 20,
    shadowColor: "#FF1744",
    shadowOpacity: 0.7,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 0 },
    elevation: 12,
    borderWidth: 3,
    borderColor: "#FF1744",
  },
  sosBtnEmoji: {
    fontSize: 36,
  },
  sosBtnText: {
    color: "#FFFFFF",
    fontSize: 30,
    fontWeight: "900",
    letterSpacing: 4,
    marginTop: 4,
  },
  sosBtnSub: {
    color: "#FFCDD2",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 3,
    marginTop: 4,
  },

  // Footer
  footer: {
    color: "#444",
    fontSize: 11,
    textAlign: "center",
    letterSpacing: 1,
  },
});