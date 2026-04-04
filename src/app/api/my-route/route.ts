// src/app/api/my-route/route.ts
const N8N_URL = process.env.N8N_CHAT_URL || 'http://localhost:5678/webhook-test/37ca67a2-4866-486c-a943-5283183e90a7'
const GOOGLE_STT_KEY = process.env.GOOGLE_STT_KEY || ''
const GOOGLE_TTS_KEY = process.env.GOOGLE_TTS_KEY || ''

export const OPTIONS = async () => new Response(null, { status: 204, headers: corsHeaders() })

export const POST = async (request: Request) => {
  try {
    const body = await request.json()
    const { textMessage, audioBase64, sessionId, sttOnly } = body

    console.log('[DEBUG] Body reçu:', JSON.stringify({
      sessionId, sttOnly, hasAudio: !!audioBase64,
      audioSize: audioBase64 ? audioBase64.length : 0,
      textMessage: textMessage || ''
    }))

    // ── MODE STT ONLY ──
    if (sttOnly === true && audioBase64) {
      try {
        const userText = await googleSTT(audioBase64)
        console.log('[STT] Transcription réussie:', userText)
        return Response.json({ userText }, { status: 200, headers: corsHeaders() })
      } catch (err) {
        console.error('[STT] Erreur:', err)
        return Response.json(
          { error: 'Erreur de transcription. Parlez plus fort ou plus longtemps.' },
          { status: 500, headers: corsHeaders() }
        )
      }
    }

    // ── MODE NORMAL ──
    const userText = (textMessage || '').trim()
    if (!userText) {
      return Response.json({ error: 'Message vide.' }, { status: 400, headers: corsHeaders() })
    }

    let iaText = ''
    let isFinished = false
    let analysisData: any = null

    // ── APPEL N8N ──
    try {
      console.log('[n8n] Appel vers:', N8N_URL)
      const n8nResp = await fetch(N8N_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatInput: userText,
          sessionId: sessionId || 'session_default'
        }),
      })

      if (!n8nResp.ok) {
        const errBody = await n8nResp.text()
        console.error('[n8n] Statut:', n8nResp.status, 'Body:', errBody)
        throw new Error(`n8n statut ${n8nResp.status}`)
      }

      // ✅ Lire en texte brut d'abord, puis tenter le parsing JSON
      const n8nRaw = await n8nResp.text()
      console.log('[n8n] Réponse brute (500 chars):', n8nRaw.substring(0, 500))

      if (!n8nRaw || n8nRaw.trim() === '') {
        console.error('[n8n] Réponse vide !')
        throw new Error('n8n a renvoyé une réponse vide')
      }

      let n8nData: any
      try {
        n8nData = JSON.parse(n8nRaw)
      } catch (parseErr) {
        console.warn('[n8n] Réponse non-JSON, traitement en texte brut')
        n8nData = { output: n8nRaw.trim() }
      }

      console.log('[n8n] Clés reçues:', Object.keys(n8nData))

      // ── Extraire le texte de réponse ──
      const rawText = n8nData.output || n8nData.text || n8nData.message || ''
      isFinished = rawText.includes('[FIN]') || n8nData.isFinished === true
      iaText = rawText.replace(/\[FIN\]/g, '').trim()

      // ── ✅ Extraire l'analyse Big Five (gestion robuste) ──
      analysisData = extractAnalysisData(n8nData)

      console.log('[n8n] iaText:', iaText.substring(0, 80))
      console.log('[n8n] isFinished:', isFinished)
      console.log('[n8n] analysisData présent:', !!analysisData)
      if (analysisData) {
        console.log('[n8n] ✅ Analyse Big Five — clés:', Object.keys(analysisData))
        console.log('[n8n] ✅ Nombre de traits:', analysisData.traits?.length || 0)
      }

    } catch (err) {
      console.error('[n8n] Erreur:', err)
      return Response.json(
        { error: 'Erreur n8n. Vérifiez que le workflow est actif.' },
        { status: 502, headers: corsHeaders() }
      )
    }

    // ── TTS (uniquement si pas fin d'entretien, pour éviter de lire le message de fin) ──
    let audioBase64Response: string | null = null
    if (iaText && !isFinished) {
      try {
        audioBase64Response = await googleTTS(iaText)
        console.log('[TTS] Audio généré avec succès')
      } catch (err) {
        console.warn('[TTS] Erreur (non bloquante):', err)
      }
    }

    // ── Réponse finale ──
    const responsePayload: any = {
      userText,
      iaText,
      audioBase64: audioBase64Response,
      isFinished,
    }

    // ✅ N'inclure analysisData QUE si elle est valide et non-null
    if (isFinished && analysisData && typeof analysisData === 'object') {
      responsePayload.analysisData = analysisData
      responsePayload.messageType = 'analysis'
      console.log('[ROUTE] ✅ Envoi analysisData au frontend avec', analysisData.traits?.length || 0, 'traits')
    } else if (isFinished) {
      responsePayload.analysisData = null
      responsePayload.messageType = 'end'
      console.warn('[ROUTE] ⚠️ Fin d\'entretien SANS analysisData valide')
    } else {
      responsePayload.messageType = 'chat'
    }

    return Response.json(responsePayload, { status: 200, headers: corsHeaders() })

  } catch (err) {
    console.error('[ROUTE] Erreur générale:', err)
    return Response.json({ error: 'Erreur serveur.' }, { status: 500, headers: corsHeaders() })
  }
}

// ══════════════════════════════════════════════
// ✅ EXTRACTION ROBUSTE DE analysisData
// ══════════════════════════════════════════════
function extractAnalysisData(n8nData: any): any {
  // Cas 1 : analysisData est déjà un objet valide
  if (n8nData.analysisData && typeof n8nData.analysisData === 'object' && n8nData.analysisData.traits) {
    console.log('[EXTRACT] Cas 1 : analysisData objet direct')
    return n8nData.analysisData
  }

  // Cas 2 : analysisData est une string JSON
  if (n8nData.analysisData && typeof n8nData.analysisData === 'string') {
    try {
      const cleaned = n8nData.analysisData
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .replace(/[\x00-\x1F\x7F]/g, ' ')
        .trim()
      const parsed = JSON.parse(cleaned)
      if (parsed && parsed.traits) {
        console.log('[EXTRACT] Cas 2 : analysisData string JSON parsée')
        return parsed
      }
    } catch (e) {
      console.warn('[EXTRACT] Cas 2 échoué:', (e as Error).message)
    }
  }

  // Cas 3 : l'analyse est imbriquée dans une autre clé
  for (const key of ['analysis', 'report', 'result', 'data', 'bigfive', 'big_five']) {
    const val = n8nData[key]
    if (val && typeof val === 'object' && val.traits) {
      console.log(`[EXTRACT] Cas 3 : trouvé dans clé "${key}"`)
      return val
    }
    if (val && typeof val === 'string') {
      try {
        const parsed = JSON.parse(val)
        if (parsed && parsed.traits) {
          console.log(`[EXTRACT] Cas 3 : parsé depuis clé string "${key}"`)
          return parsed
        }
      } catch (_) {}
    }
  }

  // Cas 4 : la réponse n8n elle-même contient les traits (structure plate)
  if (n8nData.traits && Array.isArray(n8nData.traits)) {
    console.log('[EXTRACT] Cas 4 : traits à la racine de n8nData')
    return n8nData
  }

  console.warn('[EXTRACT] ❌ Aucune analysisData trouvée')
  return null
}

// ══════════════════════════════════════════════
// GOOGLE STT
// ══════════════════════════════════════════════
async function googleSTT(audioBase64: string): Promise<string> {
  const cleanBase64 = audioBase64.replace(/^data:audio\/[^;]+;base64,/, '')
  console.log('[STT] Taille audio:', cleanBase64.length, 'chars')

  const models = ['latest_long', 'latest_short', 'default', 'phone_call', 'video']

  for (const model of models) {
    try {
      console.log(`[STT] Essai modèle "${model}"...`)
      const resp = await fetch(
        `https://speech.googleapis.com/v1/speech:recognize?key=${GOOGLE_STT_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            config: {
              encoding: 'WEBM_OPUS',
              sampleRateHertz: 48000,
              audioChannelCount: 1,
              languageCode: 'fr-FR',
              alternativeLanguageCodes: ['en-US', 'ar-SA'],
              enableAutomaticPunctuation: true,
              model: model,
              useEnhanced: true,
            },
            audio: { content: cleanBase64 },
          }),
        }
      )

      if (!resp.ok) {
        const errText = await resp.text()
        console.warn(`[STT] Modèle "${model}" échoué (${resp.status}):`, errText.substring(0, 120))
        continue
      }

      const data = await resp.json()
      const transcript = data.results
        ?.map((r: any) => r.alternatives?.[0]?.transcript || '')
        .join(' ').trim()

      if (transcript) {
        console.log(`[STT] ✅ Succès modèle "${model}": "${transcript}"`)
        return transcript
      }
      console.warn(`[STT] Modèle "${model}": réponse vide`)
    } catch (err) {
      console.warn(`[STT] Erreur modèle "${model}":`, err)
    }
  }
  throw new Error('Transcription impossible — parlez plus fort (min 3 secondes)')
}

// ══════════════════════════════════════════════
// GOOGLE TTS
// ══════════════════════════════════════════════
async function googleTTS(text: string): Promise<string> {
  const resp = await fetch(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${GOOGLE_TTS_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: { text: text.substring(0, 5000) },
        voice: { languageCode: 'fr-FR', name: 'fr-FR-Wavenet-D', ssmlGender: 'MALE' },
        audioConfig: { audioEncoding: 'MP3', speakingRate: 1.0, pitch: 0 },
      }),
    }
  )
  if (!resp.ok) throw new Error(`Google TTS ${resp.status}`)
  const data = await resp.json()
  if (!data.audioContent) throw new Error('Pas de contenu audio TTS')
  return data.audioContent
}

// ══════════════════════════════════════════════
// CORS
// ══════════════════════════════════════════════
function corsHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  }
}