import os

DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082").rstrip("/")
AUTH_SERVICE_URL = os.getenv("AUTH_SERVICE_URL", "http://auth-service:8081").rstrip("/")
OFF_USER_AGENT = os.getenv("OFF_USER_AGENT", "CaloriCheck/1.0 (local-selfhosted)")
USDA_API_KEY = os.getenv("USDA_API_KEY", "DEMO_KEY")
INTERNAL_API_SECRET = os.getenv("INTERNAL_API_SECRET", "").strip()
