import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import axios from 'axios';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Math.max(3000, Number(process.env.PORT) || 3000);

  app.use(cors());
  app.use(express.json());

  // Mock Data Fallbacks
  const MOCK_TOLL_PRICE = 45000;
  const MOCK_TRAFFIC_DELAY = 12; // minutes

  app.get('/api/test-routes', async (req, res) => {
    try {
      const mapsRes = await axios.post(
        'https://routes.googleapis.com/directions/v2:computeRoutes',
        {
          origin: { address: 'Jakarta' },
          destination: { address: 'Bandung' },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          extraComputations: ['TOLLS'],
          routeModifiers: {
            tollPasses: [
              'ID_E_TOLL'
            ]
          },
          computeAlternativeRoutes: true
        },
        {
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': process.env.GOOGLE_MAPS_API_KEY,
            'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.travelAdvisory.tollInfo,routes.distanceMeters,routes.description'
          }
        }
      );
      res.json(mapsRes.data);
    } catch (err) {
      res.json({ error: err.response?.data || err.message });
    }
  });

  app.post('/api/analyze', async (req, res) => {
    try {
      const { origin, destination } = req.body;

      // 1. Fetch Weather from wttr.in for Origin and Destination
      let weatherOrigin = { condition: 'Cerah (Fallback)', tempC: '30' };
      let weatherDestination = { condition: 'Cerah (Fallback)', tempC: '28' };
      let severeWarnings = [];

      try {
         const [originRes, destRes] = await Promise.allSettled([
           axios.get(`https://wttr.in/${encodeURIComponent(origin)}?format=j1`, { timeout: 4000 }),
           axios.get(`https://wttr.in/${encodeURIComponent(destination)}?format=j1`, { timeout: 4000 })
         ]);

         const parseWeather = (resData) => {
           const condition = resData?.current_condition?.[0];
           return {
             condition: condition?.weatherDesc?.[0]?.value || 'Cerah',
             tempC: condition?.temp_C || '30'
           };
         };

         if (originRes.status === 'fulfilled') weatherOrigin = parseWeather(originRes.value.data);
         if (destRes.status === 'fulfilled') weatherDestination = parseWeather(destRes.value.data);

         const detectWarnings = (locationStr, weather) => {
           let desc = weather.condition.toLowerCase();
           if (desc.includes('rain') || desc.includes('storm') || desc.includes('thunder') || desc.includes('shower') || desc.includes('hujan') || desc.includes('badai')) {
             severeWarnings.push(`Severe weather expected near ${locationStr} (${weather.condition}). Please exercise caution and maintain safe following distances.`);
           }
         };

         detectWarnings('your starting point', weatherOrigin);
         detectWarnings('your destination', weatherDestination);

      } catch (error) {
         console.warn('Weather fetch failed, using fallback.');
      }

      const apiWeatherInfo = {
        origin: weatherOrigin,
        destination: weatherDestination,
        warnings: severeWarnings
      };

      // 2. Fetch Route & Toll Data from Google Maps Routes API V2
      let apiTollPrice = MOCK_TOLL_PRICE;
      let apiTrafficDelay = MOCK_TRAFFIC_DELAY;
      let routeOptions = [];
      
      const googleMapsKey = process.env.GOOGLE_MAPS_API_KEY;
      if (googleMapsKey && googleMapsKey !== 'YOUR_API_KEY_HERE') {
        try {
          const parseWaypoint = (wp) => {
            const coordsMatch = wp.trim().match(/^(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)$/);
            if (coordsMatch) {
              return {
                location: {
                  latLng: {
                    latitude: parseFloat(coordsMatch[1]),
                    longitude: parseFloat(coordsMatch[3])
                  }
                }
              };
            }
            return { address: wp };
          };

          const mapsRes = await axios.post(
            'https://routes.googleapis.com/directions/v2:computeRoutes',
            {
              origin: parseWaypoint(origin),
              destination: parseWaypoint(destination),
              travelMode: 'DRIVE',
              routingPreference: 'TRAFFIC_AWARE',
              extraComputations: ['TOLLS'],
              routeModifiers: {
                tollPasses: [
                  'ID_E_TOLL' // specifically requesting e-toll pass pricing in Indonesia
                ]
              },
              computeAlternativeRoutes: true
            },
            {
              headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': googleMapsKey,
                'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.travelAdvisory.tollInfo,routes.distanceMeters,routes.description'
              }
            }
          );
          
          if (mapsRes.data.routes && mapsRes.data.routes.length > 0) {
            routeOptions = mapsRes.data.routes.map((r, i) => {
              const durationStr = r.duration?.replace('s', '') || '0';
              const durationSecs = parseInt(durationStr);
              const hrs = Math.floor(durationSecs / 3600);
              const mins = Math.floor((durationSecs % 3600) / 60);
              const durationFmt = hrs > 0 ? `${hrs} hr ${mins} min` : `${mins} min`;
              
              const staticDurationStr = r.staticDuration?.replace('s', '') || '0';
              const staticSecs = parseInt(staticDurationStr);
              
              const delaySecs = durationSecs - staticSecs;
              const delayMins = delaySecs > 0 ? Math.round(delaySecs / 60) : 0;
              
              const tollPriceStr = r.travelAdvisory?.tollInfo?.estimatedPrice?.[0]?.units;
              const hasTolls = !!tollPriceStr;
              const tollPrice = tollPriceStr ? parseInt(tollPriceStr, 10) : MOCK_TOLL_PRICE;
              
              const distanceKm = r.distanceMeters ? Math.round(parseInt(r.distanceMeters) / 1000) : 0;
              const description = r.description || `Route option ${i + 1}`;
              
              return {
                description,
                durationFmt,
                delayMins,
                distanceKm,
                hasTolls,
                tollPrice,
                isFastest: i === 0
              };
            });
            
            // Set main context variables from the fastest route
            const fastest = routeOptions[0];
            apiTrafficDelay = fastest.delayMins;
            apiTollPrice = fastest.tollPrice;
          }
        } catch (err) {
          console.error('Maps API V2 Error Data:', err.response?.data ? JSON.stringify(err.response.data, null, 2) : err.message);
          console.warn('Maps API V2 fetch failed, using fallback.');
        }
      } else {
        console.warn('No GOOGLE_MAPS_API_KEY provided in secrets. Using mock routing data.');
      }
      
      // If we don't have routes from API, generate some mock ones
      if (routeOptions.length === 0) {
        routeOptions = [
          {
            description: "via Jl. Tol Cipularang",
            durationFmt: "2 hr 42 min",
            delayMins: 10,
            distanceKm: 153,
            hasTolls: true,
            tollPrice: 72500,
            isFastest: true
          },
          {
            description: "via Jl. Layang Sheikh Mohammed Bin Zayed and Jl. Tol Cipularang",
            durationFmt: "2 hr 44 min",
            delayMins: 5,
            distanceKm: 154,
            hasTolls: true,
            tollPrice: 115000,
            isFastest: false
          },
          {
            description: "via Jl. Layang Sheikh Mohammed Bin Zayed, Jl. Tol Jakarta - Cikampek and Jl. Tol Cipularang",
            durationFmt: "2 hr 51 min",
            delayMins: 20,
            distanceKm: 153,
            hasTolls: true,
            tollPrice: 95000,
            isFastest: false
          }
        ];
      }

      const mapUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=driving`;
      let embedUrl = `https://maps.google.com/maps?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}&output=embed`;
      if (googleMapsKey && googleMapsKey !== 'YOUR_API_KEY_HERE') {
        embedUrl = `https://www.google.com/maps/embed/v1/directions?key=${googleMapsKey}&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&mode=driving`;
      }

      res.json({ apiTollPrice, apiTrafficDelay, apiWeather: apiWeatherInfo, mapUrl, embedUrl, routeOptions });

    } catch (error) {
      console.error('API Error:', error instanceof Error ? error.message : String(error));
      res.status(500).json({ error: 'Failed to fetch process request: ' + (error.message || String(error)) });
    }
  });

  // Use Vite middleware
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa'
  });
  app.use(vite.middlewares);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

startServer();
