import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyzeHandler } from './server-lib/analyze.js';
import { sessionHandler } from './server-lib/auth.js';
import { leadLookupHandler } from './server-lib/leadLookup.js';
import { peopleLookupHandler } from './server-lib/npiPeople.js';
import { hunterHandler } from './server-lib/hunter.js';
import { geocodeHandler, overpassHandler } from './server-lib/osm.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

// Runs the app locally. On Vercel, the files in api/ expose the same handlers.
async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.all('/api/auth/session', sessionHandler);
  app.all('/api/osm/geocode', geocodeHandler);
  app.all('/api/osm/overpass', overpassHandler);
  app.all('/api/calls/analyze', analyzeHandler);
  app.all('/api/leads/lookup', leadLookupHandler);
  app.all('/api/leads/people', peopleLookupHandler);
  app.all('/api/leads/hunter', hunterHandler);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Solvera Lead & Call Console server running on port ${PORT}`);
  });
}

void startServer();
