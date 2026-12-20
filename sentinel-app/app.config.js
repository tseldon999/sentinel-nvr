// Extends app.json with values that come from the build environment (GitHub Actions secrets or your shell):
//   EXPO_PROJECT_ID       - optional EAS project ID (only iOS uses Expo push; Android talks to Firebase directly)
//   google-services.json  - Firebase config in this folder (needed for push on Android)
//   ANDROID_VERSION_CODE  - set by CI so each build installs over the last
const fs = require("fs");
const path = require("path");

module.exports = ({ config }) => {
  config.extra = config.extra || {};
  config.extra.eas = config.extra.eas || {};
  if (process.env.EXPO_PROJECT_ID) config.extra.eas.projectId = process.env.EXPO_PROJECT_ID;
  if (fs.existsSync(path.join(__dirname, "google-services.json"))) config.android.googleServicesFile = "./google-services.json";
  if (process.env.ANDROID_VERSION_CODE) config.android.versionCode = parseInt(process.env.ANDROID_VERSION_CODE, 10);
  return config;
};
