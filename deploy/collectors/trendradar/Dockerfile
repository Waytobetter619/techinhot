# syntax=docker/dockerfile:1
FROM wantcat/trendradar:6.12.0
ADD https://github.com/sansan0/TrendRadar.git#ad2221fae0d908f6c11f40f70680dd5f9b41cd5d:config /app/config/
# Site overrides stay in the existing host directory. A fresh checkout uses the release defaults.
ENTRYPOINT ["sh", "-ec", "cp -R /overrides/. /app/config/ && exec /entrypoint.sh"]
