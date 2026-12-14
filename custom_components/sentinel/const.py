"""Constants for the Sentinel NVR integration."""
DOMAIN = "sentinel"
CONF_URL = "url"
CONF_TOKEN = "token"
CONF_VERIFY_SSL = "verify_ssl"
STATUS_INTERVAL = 15  # seconds between /api/status polls
CAPS_INTERVAL = 30  # seconds between capability reads (Sentinel caches the camera's state itself)
STATS_INTERVAL = 120  # detections-today counters
EVENT_FIRED = "sentinel_event"  # HA bus event for every detection
PROXY_URL = "/api/sentinel_proxy/{entry_id}/{path}"
# capability domains Sentinel reports -> HA platforms
CAP_PLATFORMS = {"switch", "select", "number", "button", "light", "siren", "sensor"}
