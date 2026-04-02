import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { Users } from './collections/Users'
import { Media } from './collections/Media'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default buildConfig({

  cors: [
    'http://127.0.0.1:5500',
    'http://localhost:5500',
    'http://localhost:3000',
  ],

  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },

  endpoints: [
    {
      path: '/chat',
      method: 'post',
      handler: async (req) => {
        try {
          const body = await (req as Request).json()
          const { audioBase64, textMessage, sessionId } = body
          let userText = textMessage

          const GOOGLE_STT_KEY = process.env.GOOGLE_STT_KEY
          const GOOGLE_TTS_KEY = process.env.GOOGLE_TTS_KEY

          // ✅ URL du Chat Trigger n8n (local ou cloud)
          const N8N_CHAT_URL = process.env.N8N_CHAT_URL?.trim()

          if (!N8N_CHAT_URL) {
            console.error('❌ [Payload] N8N_CHAT_URL manquante dans .env')
            return Response.json({ error: 'Configuration serveur incomplète.' }, { status: 500 })
          }

          // ── STT (Audio → Texte) ─────────────────────────────────────
          if (audioBase64) {
            if (!GOOGLE_STT_KEY) {
              return Response.json({ error: 'GOOGLE_STT_KEY manquante.' }, { status: 500 })
            }
            console.log('🎙️ [Payload] Envoi audio à Google STT...')
            const sttResponse = await fetch(
              `https://speech.googleapis.com/v1/speech:recognize?key=${GOOGLE_STT_KEY}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  config: { encoding: 'WEBM_OPUS', sampleRateHertz: 48000, languageCode: 'fr-FR' },
                  audio: { content: audioBase64 },
                }),
              }
            )
            if (!sttResponse.ok) {
              const errData = await sttResponse.json()
              return Response.json({ error: 'Erreur STT : ' + (errData?.error?.message || 'inconnue') }, { status: 502 })
            }
            const sttData = await sttResponse.json()
            userText = sttData.results?.[0]?.alternatives?.[0]?.transcript || ''
            if (!userText) {
              return Response.json({ error: 'Aucun son détecté. Réessayez.' }, { status: 400 })
            }
            console.log(`🎙️ [Payload] Transcrit : "${userText}"`)
          }

          // ── Appel Chat Trigger n8n ──────────────────────────────────
          // ✅ Le Chat Trigger attend : { chatInput, sessionId }
          console.log(`🧠 [Payload] Envoi au Chat Trigger n8n : "${userText}"`)
          const n8nResponse = await fetch(N8N_CHAT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chatInput: userText,           // ✅ Format Chat Trigger
              sessionId: sessionId || 'session_default',
            }),
          })

          if (!n8nResponse.ok) {
            console.error(`❌ [Payload] Erreur n8n : status ${n8nResponse.status}`)
            return Response.json(
              { error: `Erreur n8n (${n8nResponse.status}). Vérifiez que le workflow est actif.` },
              { status: 502 }
            )
          }

          // ✅ Le Chat Trigger renvoie { output } ou { text }
          const n8nRawText = await n8nResponse.text()
          console.log('📨 [Payload] Réponse brute n8n :', n8nRawText.substring(0, 200))

          let n8nData: any = {}
          try {
            n8nData = JSON.parse(n8nRawText)
          } catch(e) {
            console.warn('⚠️ [Payload] Réponse n8n non-JSON :', n8nRawText)
            n8nData = { output: n8nRawText }
          }

          // ✅ Compatible Chat Trigger (output) et Webhook (texte)
          const iaText: string =
            n8nData.output   ||
            n8nData.texte    ||
            n8nData.text     ||
            n8nData.message  ||
            n8nData.response ||
            ''

          const isFinished = n8nData.isFinished || iaText.includes('[FIN]') || false
          const cleanText = iaText.replace('[FIN]', '').trim()

          if (!cleanText) {
            console.warn('⚠️ [Payload] Aucun texte reçu de n8n')
            return Response.json(
              { error: 'Aucune réponse reçue. Vérifiez que le workflow n8n est actif.' },
              { status: 502 }
            )
          }

          // ── TTS (Texte IA → Voix) ───────────────────────────────────
          let audioOutputBase64: string | null = null
          if (cleanText && GOOGLE_TTS_KEY) {
            console.log('🔊 [Payload] Génération voix Google TTS...')
            const ttsResponse = await fetch(
              `https://texttospeech.googleapis.com/v1/text:synthesize?key=${GOOGLE_TTS_KEY}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  input: { text: cleanText },
                  voice: { languageCode: 'fr-FR', name: 'fr-FR-Neural2-B' },
                  audioConfig: { audioEncoding: 'MP3' },
                }),
              }
            )
            if (ttsResponse.ok) {
              const ttsData = await ttsResponse.json()
              audioOutputBase64 = ttsData.audioContent || null
              console.log('🔊 [Payload] Voix générée.')
            } else {
              console.warn('⚠️ [Payload] TTS échoué — voix ignorée.')
            }
          }

          console.log('✅ [Payload] Réponse envoyée au frontend.')

          return Response.json({
            userText,
            iaText:      cleanText,
            audioBase64: audioOutputBase64,
            isFinished,
            pdfBase64:   n8nData.pdfBase64   || null,
            pdfFileName: n8nData.pdfFileName  || 'Rapport_Big_Five.pdf',
          })

        } catch (error) {
          console.error('❌ [Payload] Erreur serveur :', error)
          return Response.json({ error: 'Erreur serveur interne.' }, { status: 500 })
        }
      },
    },
  ],

  collections: [Users, Media],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: sqliteAdapter({
    client: {
      url: process.env.DATABASE_URL || 'file:./payload.db',
    },
  }),
  sharp,
  plugins: [],
})