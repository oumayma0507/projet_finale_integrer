// src/app/my-route/route.ts
// Architecture : Frontend → Payload (STT + TTS) → n8n (IA) → Payload → Frontend

const N8N_URL = process.env.N8N_CHAT_URL || 'http://localhost:5678/webhook/efb39f42-5792-4fa5-9490-fefb6a4d2d81/chat'
const GOOGLE_STT_KEY = process.env.GOOGLE_STT_KEY || ''
const GOOGLE_TTS_KEY = process.env.GOOGLE_TTS_KEY || ''

// =============================================
// OPTIONS — CORS (important pour localhost)
// =============================================
export const OPTIONS = async () => {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  })
}

// =============================================
// POST — Point d'entrée principal du frontend
// =============================================
export const POST = async (request: Request) => {
  try {
    const body = await request.json()
    const { textMessage, audioBase64, sessionId } = body

    let userText = textMessage || ''

    // ── ÉTAPE 1 : STT (si message vocal) ──────────────────────────
    if (audioBase64 && !textMessage) {
      try {
        userText = await googleSTT(audioBase64)
        console.log('[STT] Transcription :', userText)
      } catch (sttError) {
        console.error('[STT] Erreur :', sttError)
        return Response.json(
          { error: 'Erreur de transcription vocale.' },
          { status: 500, headers: corsHeaders() }
        )
      }
    }

    if (!userText || userText.trim() === '') {
      return Response.json(
        { error: 'Message vide — impossible de traiter.' },
        { status: 400, headers: corsHeaders() }
      )
    }

    // ── ÉTAPE 2 : Appel n8n ───────────────────────────────────────
    let iaText = ''
    let isFinished = false

    try {
      const n8nResponse = await fetch(N8N_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatInput: userText,
          sessionId: sessionId || 'session_default',
        }),
      })

      if (!n8nResponse.ok) {
        throw new Error(`n8n a retourné le statut ${n8nResponse.status}`)
      }

      const n8nData = await n8nResponse.json()
      const rawText = n8nData.output || n8nData.text || n8nData.message || ''

      // Détecter la fin d'entretien
      isFinished = rawText.includes('[FIN]')

      // Nettoyer [FIN] pour l'affichage et le TTS
      iaText = rawText.replace('[FIN]', '').trim()

      console.log('[n8n] Réponse IA :', iaText, '| Fin :', isFinished)
    } catch (n8nError) {
      console.error('[n8n] Erreur :', n8nError)
      return Response.json(
        { error: 'Erreur de communication avec n8n. Vérifiez que le workflow est actif.' },
        { status: 502, headers: corsHeaders() }
      )
    }

    // ── ÉTAPE 3 : TTS (générer l'audio de la réponse IA) ─────────
    let audioBase64Response: string | null = null

    if (iaText) {
      try {
        audioBase64Response = await googleTTS(iaText)
        console.log('[TTS] Audio généré avec succès')
      } catch (ttsError) {
        // TTS non bloquant — on continue sans audio
        console.warn('[TTS] Erreur (non bloquante) :', ttsError)
      }
    }

    // ── ÉTAPE 4 : Retour au frontend ──────────────────────────────
    return Response.json(
      {
        userText,       // texte transcrit (utile si vocal)
        iaText,         // réponse de l'IA (sans [FIN])
        audioBase64: audioBase64Response,  // audio TTS en base64
        isFinished,     // true si l'entretien est terminé
      },
      { status: 200, headers: corsHeaders() }
    )
  } catch (err) {
    console.error('[ROUTE] Erreur générale :', err)
    return Response.json(
      { error: 'Erreur serveur inattendue.' },
      { status: 500, headers: corsHeaders() }
    )
  }
}

// =============================================
// GOOGLE STT — Speech to Text
// =============================================
async function googleSTT(audioBase64: string): Promise<string> {
  // Nettoyer le préfixe data URI si présent
  const cleanBase64 = audioBase64.replace(/^data:audio\/[^;]+;base64,/, '')

  const requestBody = {
    config: {
      encoding: 'WEBM_OPUS',        // format MediaRecorder navigateur
      sampleRateHertz: 48000,
      languageCode: 'fr-FR',
      alternativeLanguageCodes: ['en-US'],
      enableAutomaticPunctuation: true,
    },
    audio: {
      content: cleanBase64,
    },
  }

  const response = await fetch(
    `https://speech.googleapis.com/v1/speech:recognize?key=${GOOGLE_STT_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    }
  )

  if (!response.ok) {
    const errData = await response.text()
    throw new Error(`Google STT erreur ${response.status}: ${errData}`)
  }

  const data = await response.json()

  // Extraire le texte transcrit
  const transcript = data.results
    ?.map((r: any) => r.alternatives?.[0]?.transcript || '')
    .join(' ')
    .trim()

  if (!transcript) {
    throw new Error('Google STT : aucune transcription retournée')
  }

  return transcript
}

// =============================================
// GOOGLE TTS — Text to Speech
// =============================================
async function googleTTS(text: string): Promise<string> {
  // Limiter à 5000 caractères (limite Google TTS)
  const limitedText = text.substring(0, 5000)

  const requestBody = {
    input: { text: limitedText },
    voice: {
      languageCode: 'fr-FR',
      name: 'fr-FR-Wavenet-D',   // voix masculine naturelle
      ssmlGender: 'MALE',
    },
    audioConfig: {
      audioEncoding: 'MP3',
      speakingRate: 1.0,
      pitch: 0,
    },
  }

  const response = await fetch(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${GOOGLE_TTS_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    }
  )

  if (!response.ok) {
    const errData = await response.text()
    throw new Error(`Google TTS erreur ${response.status}: ${errData}`)
  }

  const data = await response.json()

  if (!data.audioContent) {
    throw new Error('Google TTS : pas de contenu audio retourné')
  }

  return data.audioContent // déjà en base64 MP3
}

// =============================================
// CORS HEADERS — Autoriser le frontend local
// =============================================
function corsHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  }
}