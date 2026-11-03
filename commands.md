 Terminal 1, the backend:
  npm run backend:dev
  Terminal 2, the app:
  npm run dev
  Then open http://localhost:5173. The app sends its API calls to the backend on port 8000 by itself.

  To confirm the backend is up, open http://localhost:8000/api/v1/health. It should show {"ok":true}.