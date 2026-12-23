<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/85992780-dd43-4034-ad93-336856e3bf70

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Deploy to Vercel

1. Push this project to a private GitHub repository and import it in Vercel. The build settings come from `vercel.json`.
2. Before deploying, add these environment variables in the Vercel project:
   - `GEMINI_API_KEY`: your Gemini API key
   - `APP_PASSWORD`: a long, random password your team uses to sign in
   - `HUNTER_API_KEY` (optional): turns on **Find more emails** using [Hunter.io](https://hunter.io/api-keys). Each lookup uses one Hunter credit.
3. Deploy. After changing a variable, redeploy for it to take effect. Changing `APP_PASSWORD` signs everyone out.

Contacts and calls are saved in each person's browser and are not shared between users.
