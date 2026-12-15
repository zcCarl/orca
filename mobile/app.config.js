// Bare expo-notifications defaults to sandbox entitlements while non-dev push-token.ts reports production, silently losing TestFlight/App Store pushes.
// Derive APNs mode from release workflow env; Expo still supplies app.json, including Fastlane version/buildNumber rewrites, for everything else.
const APS_ENVIRONMENT =
  process.env.ORCA_IOS_APS_ENVIRONMENT === 'production' ? 'production' : 'development'

const deployment = require('../src/shared/private-cloud/deployment.json')
const isPrivate = deployment.kind === 'selfHosted'
const applicationId = deployment.mobileId
if (isPrivate && (!applicationId || !deployment.namespace)) {
  throw new Error('Invalid private application identity')
}

function privateGoogleServices() {
  const file = process.env.ORCA_PRIVATE_GOOGLE_SERVICES || './private-google-services.json'
  const path = require('node:path').resolve(__dirname, file)
  const fs = require('node:fs')
  if (!fs.existsSync(path) && !process.env.ORCA_PRIVATE_GOOGLE_SERVICES) {
    return undefined
  }
  const data = JSON.parse(fs.readFileSync(path, 'utf8'))
  const project = data.project_info?.project_id
  if (
    !project ||
    project === 'onorca-cloud' ||
    !Array.isArray(data.client) ||
    data.client.length !== 1 ||
    data.client[0]?.client_info?.android_client_info?.package_name !== applicationId
  ) {
    throw new Error('Expected a dedicated private Firebase project and application ID')
  }
  return file
}

module.exports = ({ config }) => ({
  ...config,
  ...(isPrivate && {
    name: 'Orca Private',
    slug: `orca-${deployment.namespace}`,
    scheme: `orca-${deployment.namespace}`,
    extra: {},
    android: {
      ...config.android,
      package: applicationId,
      googleServicesFile: privateGoogleServices()
    }
  }),
  // `expo run` installs a dev-client build cached for the current native fingerprint instead of
  // rebuilding; scripts/native-client.mjs populates the cache.
  buildCacheProvider: { plugin: './scripts/native-build-cache.cjs' },
  ios: {
    ...config.ios,
    ...(isPrivate && { bundleIdentifier: applicationId }),
    entitlements: { ...config.ios?.entitlements, 'aps-environment': APS_ENVIRONMENT }
  },
  plugins: (config.plugins ?? []).map((plugin) =>
    plugin === 'expo-notifications'
      ? [
          'expo-notifications',
          {
            enableBackgroundRemoteNotifications: true,
            mode: APS_ENVIRONMENT,
            icon: './assets/notification-icon.png'
          }
        ]
      : plugin
  )
})
