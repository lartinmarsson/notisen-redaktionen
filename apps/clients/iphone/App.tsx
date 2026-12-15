import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, AppState, Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as WebBrowser from "expo-web-browser";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { navigation, PAIR, START } from "./navigation";

const source = { uri: START };

// Login and polling happen on our website, using one WKWebView cookie store.
// The native client never receives the device secret, chat or session token.
function Stringer() {
  const [instance, setInstance] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [privateScreen, setPrivateScreen] = useState(AppState.currentState !== "active");
  const opening = useRef(false);
  const restarting = useRef(false);
  const crashes = useRef(0);

  useEffect(() => {
    const sub = AppState.addEventListener("change", state => setPrivateScreen(state !== "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!loading) return;
    const timeout = setTimeout(() => setError(true), 25000);
    return () => clearTimeout(timeout);
  }, [loading, instance]);

  const restart = useCallback(() => {
    if (restarting.current) return;
    restarting.current = true;
    setLoading(true);
    setError(false);
    setInstance(key => key + 1);
  }, []);
  useEffect(() => { restarting.current = false; }, [instance]);

  const open = useCallback(async (url: string, tapped: boolean) => {
    const action = navigation(url, tapped);
    if (action === "signIn") { restart(); return; }
    if (opening.current || (action !== "pair" && action !== "external")) return;
    opening.current = true;
    try {
      // Pair in the default browser so Google's sign-in is outside the app.
      if (action === "pair") await Linking.openURL(PAIR);
      else await WebBrowser.openBrowserAsync(url, { controlsColor: "#ed645a", dismissButtonStyle: "done" });
    } catch {
      // Keep any unsent chat text in place if a link cannot be opened.
      Alert.alert("Länken gick inte att öppna", "Kontrollera anslutningen och försök igen.");
    } finally { opening.current = false; }
  }, [restart]);

  return (
    <SafeAreaView style={styles.app}>
      <StatusBar style="light" />
      <WebView
        key={instance}
        source={source}
        style={styles.app}
        containerStyle={styles.app}
        applicationNameForUserAgent="Stringer-iOS/0.1.0"
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        allowsBackForwardNavigationGestures
        allowsLinkPreview={false}
        allowsInlineMediaPlayback
        javaScriptCanOpenWindowsAutomatically={false}
        mediaCapturePermissionGrantType="prompt"
        thirdPartyCookiesEnabled={false}
        sharedCookiesEnabled={false}
        allowFileAccess={false}
        mixedContentMode="never"
        // Let the delegate handle ALL schemes. Otherwise the WebView library
        // forwards unrecognized schemes to the OS before our policy runs.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={req => {
          const tapped = req.navigationType === "click";
          if (navigation(req.url, tapped) === "internal") return true;
          if (req.isTopFrame !== false) void open(req.url, tapped);
          return false;
        }}
        onOpenWindow={({ nativeEvent }) => void open(nativeEvent.targetUrl, true)}
        onNavigationStateChange={nav => {
          if (navigation(nav.url) === "signIn") restart();
        }}
        onContentProcessDidTerminate={() => {
          if (Date.now() - crashes.current < 30000) { setError(true); return; }
          crashes.current = Date.now();
          restart();
        }}
        onLoad={() => setLoading(false)}
        onError={() => setError(true)}
        onHttpError={({ nativeEvent: e }) => {
          if (e.url === START && e.statusCode >= 400) setError(true);
        }}
      />
      {(privateScreen || loading || error) && (
        <View style={styles.screen} accessibilityViewIsModal>
          <Image style={styles.icon} source={require("./assets/icon.png")} />
          <Text style={styles.title}>Stringer</Text>
          {!privateScreen && (error ? (
            <>
              <Text style={styles.info}>Det gick inte att öppna Stringer. Kontrollera din uppkoppling och försök igen.</Text>
              <Pressable accessibilityRole="button" onPress={restart}
                style={({ pressed }) => [styles.retry, pressed && { opacity: 0.75 }]}>
                <Text style={styles.label}>Försök igen</Text>
              </Pressable>
            </>
          ) : <ActivityIndicator accessibilityLabel="Öppnar Stringer" color="#ed645a" style={styles.spinner} />)}
        </View>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return <SafeAreaProvider><Stringer /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: "#151413" },
  screen: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 28, backgroundColor: "#151413" },
  icon: { width: 76, height: 76, borderRadius: 19, marginBottom: 14 },
  title: { color: "#f6f4f1", fontWeight: "700", fontSize: 26, letterSpacing: -0.6 },
  spinner: { marginTop: 22 },
  info: { color: "#cfc9c1", fontSize: 16, textAlign: "center", maxWidth: 300, lineHeight: 23, marginVertical: 20 },
  retry: { backgroundColor: "#ed796c", paddingVertical: 14, paddingHorizontal: 24, borderRadius: 22 },
  label: { color: "#201817", fontSize: 16, fontWeight: "600" },
});
