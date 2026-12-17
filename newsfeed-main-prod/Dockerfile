# The morning news job (daily.py) as a container: collect, process, report. Runs once and exits.
#
#   docker build -t newsfeed-daily newsfeed-main-prod
#   docker run --rm --env-file .env newsfeed-daily                  # dry run: the watch list only
#   docker run --rm --env-file .env newsfeed-daily --go             # the real run
#
# Keys come from environment variables (on AWS: ECS task secrets from Secrets Manager):
#   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, EXA_API_KEY, VITE_OPENAI_API_KEY, VITE_GOOGLE_MAPS_API_KEY
# The scripts use only the Python and Node standard libraries: nothing to install.
FROM python:3.12-slim

# Node 20 for the collectors (ingest/*.mjs): only the node binary is needed, no npm packages.
COPY --from=node:20-slim /usr/local/bin/node /usr/local/bin/node

# The folder name matters: the pipeline finds its cache under <parent>/newsfeed-main-prod/.
WORKDIR /app/newsfeed-main-prod
COPY . .

# A plain user, not root.
RUN useradd --create-home newsfeed && mkdir -p cache output ingest/output && chown -R newsfeed /app
USER newsfeed

ENV PYTHONUNBUFFERED=1
ENTRYPOINT ["python3", "-I", "daily.py"]
