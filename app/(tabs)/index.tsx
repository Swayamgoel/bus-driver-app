// ============================================================
//  🚌 SHIELDTRACK — SECURE DRIVER UI (DEVICE LOCKED)
// ============================================================

import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";
import * as Location from "expo-location";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Dimensions,
  KeyboardAvoidingView, Platform,
  StatusBar,
  StyleSheet,
  Text, TextInput, TouchableOpacity,
  Vibration,
  View
} from "react-native";
import MapView, { Marker } from "react-native-maps";

// ============================================================
//  🔑 SUPABASE CREDENTIALS
// ============================================================
const SUPABASE_URL = "https://jfcogclthfiuomluerhd.supabase.co"; 
const SUPABASE_ANON_KEY = "sb_publishable_lm1Rtdff0nrPq8C1QsezLA_1eIUgT8U"; 
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const TRACKING_INTERVAL_MS = 7000;
const { width, height } = Dimensions.get("window");

export default function App() {
  // --- AUTH & SECURITY STATE ---
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [inputSchoolCode, setInputSchoolCode] = useState("");
  const [inputBusId, setInputBusId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  
  // --- TRACKING STATE ---
  const [isTracking, setIsTracking] = useState(false);
  const [location, setLocation] = useState(null);
  const [status, setStatus] = useState("OFFLINE"); 
  const [permissionGranted, setPermissionGranted] = useState(false);

  const intervalRef = useRef(null);
  const sosAnim = useRef(new Animated.Value(1)).current;
  const mapRef = useRef(null);

  // ── 1. Device Registration (Runs on App Start) ──────────────
  useEffect(() => {
    const getOrCreateDeviceId = async () => {
      let storedId = await AsyncStorage.getItem("shieldtrack_device_id");
      if (!storedId) {
        // Create a random unique ID for this specific physical phone
        storedId = "DEVICE_" + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
        await AsyncStorage.setItem("shieldtrack_device_id", storedId);
      }
      setDeviceId(storedId);
    };
    getOrCreateDeviceId();
  }, []);

  // ── 2. Initialization (Runs after Login) ────────────────────
  useEffect(() => {
    if (isLoggedIn) {
      requestLocationPermission();
      Animated.loop(
        Animated.sequence([
          Animated.timing(sosAnim, { toValue: 1.05, duration: 800, useNativeDriver: true }),
          Animated.timing(sosAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
        ])
      ).start();
    }
    return () => stopTrackingInterval();
  }, [isLoggedIn]);

  const requestLocationPermission = async () => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    setPermissionGranted(status === "granted");
    if (status === "granted") {
      const initialLoc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setLocation(initialLoc.coords);
    }
  };

  // ── 3. High-Security Login Handler ──────────────────────────
  const handleLogin = async () => {
    if (!inputSchoolCode.trim() || !inputBusId.trim()) {
      Alert.alert("Missing Info", "Please enter both Institute Code and Bus ID.");
      return;
    }

    setIsAuthenticating(true);
    const formattedSchool = inputSchoolCode.trim().toUpperCase();
    const formattedBus = inputBusId.trim().toUpperCase();

    // STEP A: Check if the bus is officially registered by the Admin
    const { data: fleetData, error: fleetError } = await supabase
      .from("registered_fleet")
      .select("*")
      .eq("school_code", formattedSchool)
      .eq("bus_id", formattedBus)
      .single();

    if (fleetError || !fleetData) {
      setIsAuthenticating(false);
      Alert.alert("Access Denied", "This Bus ID is not registered to this Institute. Please contact your Admin.");
      return;
    }

    // STEP B: Check the Device Lock (Prevent 2 phones using the same Bus ID)
    if (fleetData.locked_device_id === null) {
      // First time logging in! Lock this bus to this phone.
      const { error: lockError } = await supabase
        .from("registered_fleet")
        .update({ locked_device_id: deviceId })
        .eq("bus_id", formattedBus);
        
      if (lockError) {
        Alert.alert("Error", "Could not lock device to this bus.");
        setIsAuthenticating(false);
        return;
      }
    } else if (fleetData.locked_device_id !== deviceId) {
      // Someone else's phone is already locked to this bus!
      setIsAuthenticating(false);
      Alert.alert(
        "Security Alert", 
        "This Bus ID is already active on another driver's phone. Contact Admin to reset the device lock."
      );
      return;
    }

    // SUCCESS: The bus is registered AND it belongs to this phone.
    setInputSchoolCode(formattedSchool);
    setInputBusId(formattedBus);
    setIsLoggedIn(true);
    setIsAuthenticating(false);
  };

  // ── 4. Database Tracking Logic ──────────────────────────────
  const pushLocationToSupabase = async (coords, statusValue = "LIVE") => {
    const payload = {
      bus_id: inputBusId,             
      school_code: inputSchoolCode,   
      latitude: coords.latitude,
      longitude: coords.longitude,
      speed: coords.speed !== null ? parseFloat((coords.speed * 3.6).toFixed(1)) : 0,
      status: statusValue,
      updated_at: new Date().toISOString(),
    };
    await supabase.from("bus_locations").upsert(payload, { onConflict: "bus_id" });
  };

  const heartbeatTick = useCallback(async () => {
    try {
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.BestForNavigation });
      setLocation(pos.coords);
      await pushLocationToSupabase(pos.coords, "LIVE");
      
      if (mapRef.current) {
        mapRef.current.animateToRegion({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          latitudeDelta: 0.01,
          longitudeDelta: 0.01,
        });
      }
    } catch (e) {}
  }, [inputBusId, inputSchoolCode]);

  const startTrackingInterval = useCallback(() => {
    heartbeatTick();
    intervalRef.current = setInterval(heartbeatTick, TRACKING_INTERVAL_MS);
  }, [heartbeatTick]);

  const stopTrackingInterval = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  const handleStartRoute = () => {
    if (!permissionGranted) return Alert.alert("Error", "Location permission required.");
    setIsTracking(true);
    setStatus("LIVE");
    startTrackingInterval();
  };

  const handleEndRoute = () => {
    Alert.alert("End Route", "Stop tracking?", [
      { text: "Cancel", style: "cancel" },
      { text: "End Route", style: "destructive", onPress: async () => {
          stopTrackingInterval();
          setIsTracking(false);
          setStatus("OFFLINE");
          if (location) await pushLocationToSupabase(location, "OFFLINE");
      }},
    ]);
  };

  const handleSOS = () => {
    Vibration.vibrate([0, 500, 200, 500]);
    Alert.alert("🚨 EMERGENCY SOS", "Alert dispatch immediately?", [
      { text: "Cancel", style: "cancel" },
      { text: "SEND SOS", style: "destructive", onPress: async () => {
          if (location) await pushLocationToSupabase(location, "EMERGENCY");
          setStatus("EMERGENCY");
      }},
    ]);
  };

  // ── UI Helpers ─────────────────────────────────────────────
  const speedKmh = location?.speed ? (location.speed * 3.6).toFixed(0) : "0";
  const getStatusUI = () => {
    if (status === "LIVE") return { text: "ON ROUTE", color: "#00C853", icon: "navigate" };
    if (status === "EMERGENCY") return { text: "EMERGENCY", color: "#D50000", icon: "warning" };
    return { text: "OFFLINE", color: "#607D8B", icon: "cloud-offline" };
  };
  const statusUI = getStatusUI();

  // ============================================================
  //  UI: LOGIN SCREEN
  // ============================================================
  if (!isLoggedIn) {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.loginContainer}>
        <StatusBar barStyle="dark-content" backgroundColor="#fff" />
        <View style={styles.loginCard}>
          <Ionicons name="shield-checkmark" size={60} color="#2c3e50" style={{ alignSelf: 'center', marginBottom: 10 }} />
          <Text style={styles.loginTitle}>Secure Fleet Login</Text>
          <Text style={styles.loginSubtitle}>Authorized drivers only</Text>

          <Text style={styles.inputLabel}>Institute Code</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. LPU_PUNJAB"
            value={inputSchoolCode}
            onChangeText={setInputSchoolCode}
            autoCapitalize="characters"
          />

          <Text style={styles.inputLabel}>Assigned Bus ID</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. BUS-01"
            value={inputBusId}
            onChangeText={setInputBusId}
            autoCapitalize="characters"
          />

          <TouchableOpacity 
            style={[styles.loginBtn, isAuthenticating && { backgroundColor: "#7f8c8d" }]} 
            onPress={handleLogin}
            disabled={isAuthenticating}
          >
            <Text style={styles.loginBtnText}>
              {isAuthenticating ? "VERIFYING..." : "AUTHENTICATE DEVICE"}
            </Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    );
  }

  // ============================================================
  //  UI: MAIN TRACKING DASHBOARD (Same as before)
  // ============================================================
  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <MapView
        ref={mapRef}
        style={styles.map}
        initialRegion={{ latitude: location?.latitude || 30.7414, longitude: location?.longitude || 76.6502, latitudeDelta: 0.05, longitudeDelta: 0.05 }}
        showsUserLocation={true}
        showsMyLocationButton={false}
      >
        {location && isTracking && (
          <Marker coordinate={{ latitude: location.latitude, longitude: location.longitude }}>
            <View style={styles.busMarker}><Ionicons name="bus" size={20} color="#fff" /></View>
          </Marker>
        )}
      </MapView>

      <View style={styles.topBanner}>
        <View style={styles.bannerContent}>
          <Ionicons name="shield-checkmark" size={24} color="#2c3e50" />
          <Text style={styles.bannerTitle}>ShieldTrack</Text>
        </View>
        <View style={[styles.statusBadge, { backgroundColor: statusUI.color }]}>
          <Ionicons name={statusUI.icon} size={14} color="#fff" style={{ marginRight: 4 }} />
          <Text style={styles.statusText}>{statusUI.text}</Text>
        </View>
      </View>

      <View style={styles.bottomSheet}>
        <View style={styles.sheetHeader}>
          <View>
            <Text style={styles.busIdText}>{inputBusId}</Text>
            <Text style={styles.subText}>Institute: {inputSchoolCode}</Text>
          </View>
          <View style={styles.speedCircle}>
            <Text style={styles.speedNumber}>{speedKmh}</Text>
            <Text style={styles.speedLabel}>km/h</Text>
          </View>
        </View>
        <View style={styles.divider} />
        {!isTracking ? (
          <TouchableOpacity style={[styles.mainButton, styles.startBtn]} onPress={handleStartRoute}>
            <Ionicons name="power" size={24} color="#fff" style={{ marginRight: 8 }} />
            <Text style={styles.mainButtonText}>GO ONLINE</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.mainButton, styles.stopBtn]} onPress={handleEndRoute}>
            <Ionicons name="stop-circle" size={24} color="#fff" style={{ marginRight: 8 }} />
            <Text style={styles.mainButtonText}>END ROUTE</Text>
          </TouchableOpacity>
        )}
        <Animated.View style={{ transform: [{ scale: sosAnim }] }}>
          <TouchableOpacity style={styles.sosButton} onPress={handleSOS}>
            <Ionicons name="alert-circle" size={28} color="#fff" style={{ marginRight: 8 }} />
            <Text style={styles.sosButtonText}>EMERGENCY SOS</Text>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </View>
  );
}

// ============================================================
//  STYLES
// ============================================================
const styles = StyleSheet.create({
  loginContainer: { flex: 1, backgroundColor: "#f4f6f8", justifyContent: "center", padding: 20 },
  loginCard: { backgroundColor: "#fff", padding: 30, borderRadius: 20, shadowColor: "#000", shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.1, shadowRadius: 20, elevation: 10 },
  loginTitle: { fontSize: 26, fontWeight: "900", color: "#2c3e50", textAlign: "center", marginBottom: 5 },
  loginSubtitle: { fontSize: 14, color: "#7f8c8d", textAlign: "center", marginBottom: 30 },
  inputLabel: { fontSize: 12, fontWeight: "bold", color: "#95a5a6", textTransform: "uppercase", marginBottom: 5, marginLeft: 5 },
  input: { backgroundColor: "#f8f9fa", borderWidth: 2, borderColor: "#e9ecef", borderRadius: 12, padding: 15, fontSize: 16, color: "#2c3e50", marginBottom: 20, fontWeight: "600" },
  loginBtn: { backgroundColor: "#2c3e50", padding: 18, borderRadius: 12, alignItems: "center", marginTop: 10 },
  loginBtnText: { color: "#fff", fontWeight: "900", fontSize: 16, letterSpacing: 1 },
  container: { flex: 1, backgroundColor: "#fff" },
  map: { width: width, height: height },
  busMarker: { backgroundColor: "#2c3e50", padding: 8, borderRadius: 20, borderWidth: 3, borderColor: "#fff", shadowColor: "#000", shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.3, shadowRadius: 4, elevation: 5 },
  topBanner: { position: "absolute", top: 50, left: 20, right: 20, backgroundColor: "#fff", borderRadius: 15, padding: 15, flexDirection: "row", justifyContent: "space-between", alignItems: "center", shadowColor: "#000", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 10, elevation: 8 },
  bannerContent: { flexDirection: "row", alignItems: "center" },
  bannerTitle: { fontSize: 20, fontWeight: "800", color: "#2c3e50", marginLeft: 8, letterSpacing: 0.5 },
  statusBadge: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20 },
  statusText: { color: "#fff", fontWeight: "700", fontSize: 12, letterSpacing: 1 },
  bottomSheet: { position: "absolute", bottom: 0, left: 0, right: 0, backgroundColor: "#fff", borderTopLeftRadius: 30, borderTopRightRadius: 30, padding: 25, paddingBottom: 40, shadowColor: "#000", shadowOffset: { width: 0, height: -5 }, shadowOpacity: 0.1, shadowRadius: 15, elevation: 20 },
  sheetHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 20 },
  busIdText: { fontSize: 28, fontWeight: "900", color: "#1a1a1a" },
  subText: { fontSize: 14, color: "#888", fontWeight: "600", marginTop: 2 },
  speedCircle: { width: 70, height: 70, borderRadius: 35, backgroundColor: "#f4f6f8", justifyContent: "center", alignItems: "center", borderWidth: 2, borderColor: "#e1e4e8" },
  speedNumber: { fontSize: 24, fontWeight: "800", color: "#2c3e50" },
  speedLabel: { fontSize: 10, color: "#888", fontWeight: "700" },
  divider: { height: 1, backgroundColor: "#eee", marginBottom: 20 },
  mainButton: { flexDirection: "row", width: "100%", paddingVertical: 18, borderRadius: 16, justifyContent: "center", alignItems: "center", marginBottom: 15, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 5, elevation: 5 },
  startBtn: { backgroundColor: "#000", shadowColor: "#000" },
  stopBtn: { backgroundColor: "#ff9800", shadowColor: "#ff9800" },
  mainButtonText: { color: "#fff", fontSize: 18, fontWeight: "800", letterSpacing: 1 },
  sosButton: { flexDirection: "row", width: "100%", backgroundColor: "#D50000", paddingVertical: 18, borderRadius: 16, justifyContent: "center", alignItems: "center", shadowColor: "#D50000", shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.3, shadowRadius: 8, elevation: 8 },
  sosButtonText: { color: "#fff", fontSize: 18, fontWeight: "900", letterSpacing: 2 },
});