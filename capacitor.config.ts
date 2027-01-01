import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.subhi.medoformovies",
  appName: "MedoForMovies",
  webDir: "web",
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: false, // set true only while developing
    backgroundColor: "#0b0d12",
  },
  server: {
    androidScheme: "https",
    cleartext: false,
  },
};

export default config;
