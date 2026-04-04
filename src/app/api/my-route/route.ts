// src/app/api/my-route/route.ts

import { promises as fs } from 'fs'
import path from 'path'

const N8N_URL = process.env.N8N_CHAT_URL || 'http://localhost:5678/webhook/37ca67a2-4866-486c-a943-5283183e90a7'
const GOOGLE_STT_KEY = process.env.GOOGLE_STT_KEY || ''
const GOOGLE_TTS_KEY = process.env.GOOGLE_TTS_KEY || ''
const GROQ_API_KEY = process.env.GROQ_API_KEY || ''
const LOG_DIR = process.env.LOG_DIR || './logs'

// ══════════════════════════════════════════════
// ✅ LOGS STRUCTURÉS
// ══════════════════════════════════════════════
async function log(level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG', category: string, message: string, data?: any) {
  const timestamp = new Date().toISOString()
  const entry = {
    timestamp,
    level,
    category,
    message,
    ...(data ? { data } : {})
  }

  // Console
  const prefix = level === 'ERROR' ? '❌' : level === 'WARN' ? '⚠️' : level === 'DEBUG' ? '🔍' : '✅'
  console.log(`${prefix} [${category}] ${message}`, data ? JSON.stringify(data).substring(0, 200) : '')

  // Fichier
  try {
    await fs.mkdir(LOG_DIR, { recursive: true })
    const date = timestamp.slice(0, 10)
    const logFile = path.join(LOG_DIR, `entretien-${date}.log`)
    await fs.appendFile(logFile, JSON.stringify(entry) + '\n')
  } catch (e) {
    // Silencieux si écriture impossible
  }
}

// ══════════════════════════════════════════════
// ✅ FETCH AVEC TIMEOUT + RETRY
// ══════════════════════════════════════════════
async function fetchWithRetry(
  url: string,
  options: RequestInit,
  config: { maxRetries?: number, timeoutMs?: number, label?: string } = {}
): Promise<Response> {
  const { maxRetries = 2, timeoutMs = 45000, label = 'fetch' } = config

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)

      const startTime = Date.now()
      const resp = await fetch(url, { ...options, signal: controller.signal })
      clearTimeout(timer)
      const duration = Date.now() - startTime

      await log('DEBUG', label, `Réponse en ${duration}ms (tentative ${attempt + 1})`, {
        status: resp.status,
        duration,
        attempt: attempt + 1
      })

      if (resp.ok) return resp

      // Erreur serveur → retry
      if (resp.status >= 500 && attempt < maxRetries) {
        const waitMs = 1000 * (attempt + 1)
        await log('WARN', label, `Erreur ${resp.status}, retry dans ${waitMs}ms...`)
        await new Promise(r => setTimeout(r, waitMs))
        continue
      }

      return resp

    } catch (err: any) {
      if (err.name === 'AbortError') {
        await log('WARN', label, `Timeout après ${timeoutMs}ms (tentative ${attempt + 1}/${maxRetries + 1})`)
        if (attempt < maxRetries) {
          const waitMs = 2000 * (attempt + 1)
          await log('INFO', label, `Retry dans ${waitMs}ms...`)
          await new Promise(r => setTimeout(r, waitMs))
          continue
        }
        throw new Error(`Timeout après ${maxRetries + 1} tentatives (${timeoutMs}ms chacune)`)
      }
      throw err
    }
  }
  throw new Error(`Échec après ${maxRetries + 1} tentatives`)
}

// ══════════════════════════════════════════════
// ROUTE PRINCIPALE
// ══════════════════════════════════════════════
export const OPTIONS = async () => new Response(null, { status: 204, headers: corsHeaders() })

export const POST = async (request: Request) => {
  const requestId = Date.now().toString(36)

  try {
    const body = await request.json()
    const { textMessage, audioBase64, sessionId, sttOnly } = body

    await log('INFO', 'REQUEST', `Requête ${requestId}`, {
      sessionId, sttOnly, hasAudio: !!audioBase64,
      audioSize: audioBase64 ? audioBase64.length : 0,
      textMessage: (textMessage || '').substring(0, 100)
    })

    // ── MODE STT ONLY ──
    if (sttOnly === true && audioBase64) {
      try {
        const userText = await googleSTT(audioBase64)
        await log('INFO', 'STT', `Transcription réussie`, { text: userText })

        const emotion = await analyzeEmotion(userText)
        await log('INFO', 'EMOTION', `Détectée: ${emotion.label}`, { score: emotion.score })

        return Response.json({
          userText,
          emotion: emotion.label,
          emotionScore: emotion.score,
          source: 'voice'
        }, { status: 200, headers: corsHeaders() })
      } catch (err: any) {
        await log('ERROR', 'STT', err.message)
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

    // Analyser l'émotion
    let emotion = { label: 'neutre', score: 0 }
    try {
      emotion = await analyzeEmotion(userText)
      await log('INFO', 'EMOTION', `${emotion.label} (${emotion.score})`, { text: userText.substring(0, 50) })
    } catch (err: any) {
      await log('WARN', 'EMOTION', `Erreur non bloquante: ${err.message}`)
    }

    let iaText = ''
    let isFinished = false
    let analysisData: any = null

    // ── APPEL N8N AVEC RETRY ──
    try {
      await log('INFO', 'N8N', `Appel vers n8n`, { url: N8N_URL, sessionId })

      const n8nResp = await fetchWithRetry(N8N_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatInput: userText,
          sessionId: sessionId || 'session_default'
        }),
      }, { maxRetries: 2, timeoutMs: 45000, label: 'N8N' })

      if (!n8nResp.ok) {
        const errBody = await n8nResp.text()
        await log('ERROR', 'N8N', `Statut ${n8nResp.status}`, { body: errBody.substring(0, 200) })
        throw new Error(`n8n statut ${n8nResp.status}`)
      }

      const n8nRaw = await n8nResp.text()
      await log('DEBUG', 'N8N', `Réponse brute`, { length: n8nRaw.length, preview: n8nRaw.substring(0, 300) })

      if (!n8nRaw || n8nRaw.trim() === '') {
        await log('ERROR', 'N8N', 'Réponse vide')
        throw new Error('n8n a renvoyé une réponse vide')
      }

      let n8nData: any
      try {
        n8nData = JSON.parse(n8nRaw)
      } catch (parseErr) {
        await log('WARN', 'N8N', 'Réponse non-JSON')
        n8nData = { output: n8nRaw.trim() }
      }

      const rawText = n8nData.output || n8nData.text || n8nData.message || ''
      isFinished = rawText.includes('[FIN]') || n8nData.isFinished === true
      iaText = rawText.replace(/\[FIN\]/g, '').trim()

      analysisData = extractAnalysisData(n8nData)

      await log('INFO', 'N8N', `Réponse traitée`, {
        iaText: iaText.substring(0, 80),
        isFinished,
        hasAnalysis: !!analysisData,
        traitsCount: analysisData?.traits?.length || 0
      })

    } catch (err: any) {
      await log('ERROR', 'N8N', err.message, { requestId })
      return Response.json(
        { error: 'Erreur n8n. Vérifiez que le workflow est actif.' },
        { status: 502, headers: corsHeaders() }
      )
    }

    // ── TTS ──
    let audioBase64Response: string | null = null
    if (iaText && !isFinished) {
      try {
        audioBase64Response = await googleTTS(iaText)
        await log('INFO', 'TTS', 'Audio généré')
      } catch (err: any) {
        await log('WARN', 'TTS', `Erreur non bloquante: ${err.message}`)
      }
    }

    // ── Réponse ──
    const responsePayload: any = {
      userText,
      iaText,
      audioBase64: audioBase64Response,
      isFinished,
      emotion: emotion.label,
      emotionScore: emotion.score,
    }

    if (isFinished && analysisData && typeof analysisData === 'object') {
      responsePayload.analysisData = analysisData
      responsePayload.messageType = 'analysis'
      await log('INFO', 'ROUTE', `✅ Analyse envoyée au frontend`, {
        traits: analysisData.traits?.map((t: any) => `${t.name}:${t.score}`),
        requestId
      })
    } else if (isFinished) {
      responsePayload.analysisData = null
      responsePayload.messageType = 'end'
      await log('WARN', 'ROUTE', 'Fin sans analysisData', { requestId })
    } else {
      responsePayload.messageType = 'chat'
    }

    return Response.json(responsePayload, { status: 200, headers: corsHeaders() })

  } catch (err: any) {
    await log('ERROR', 'ROUTE', `Erreur générale: ${err.message}`, { requestId })
    return Response.json({ error: 'Erreur serveur.' }, { status: 500, headers: corsHeaders() })
  }
}

// ══════════════════════════════════════════════
// ANALYSE D'ÉMOTION VIA GROQ
// ══════════════════════════════════════════════
async function analyzeEmotion(text: string): Promise<{ label: string, score: number }> {
  if (!GROQ_API_KEY || text.length < 3) {
    return { label: 'neutre', score: 0 }
  }

  try {
    const resp = await fetchWithRetry('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'llama-3.1-8b-instant',
        max_tokens: 50,
        temperature: 0,
        messages: [
          {
            role: 'system',
            content: `Analyse l'émotion de ce texte. Réponds UNIQUEMENT en JSON : {"emotion":"X","score":Y}
Émotions possibles : joie, anxiete, neutre, frustration, hesitation, confiance, tristesse, enthousiasme
Score : nombre entre -1 (très négatif) et 1 (très positif), 0 = neutre.
Pas de markdown, pas de texte, juste le JSON.`
          },
          { role: 'user', content: text }
        ],
      }),
    }, { maxRetries: 1, timeoutMs: 10000, label: 'EMOTION' })

    if (!resp.ok) return { label: 'neutre', score: 0 }

    const data = await resp.json()
    const raw = data.choices?.[0]?.message?.content || ''
    const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim()

    const first = cleaned.indexOf('{')
    const last = cleaned.lastIndexOf('}')
    if (first !== -1 && last > first) {
      const parsed = JSON.parse(cleaned.substring(first, last + 1))
      return {
        label: parsed.emotion || 'neutre',
        score: Math.max(-1, Math.min(1, Number(parsed.score || 0)))
      }
    }
    return { label: 'neutre', score: 0 }
  } catch (err) {
    return { label: 'neutre', score: 0 }
  }
}

// ══════════════════════════════════════════════
// EXTRACTION ROBUSTE DE analysisData
// ══════════════════════════════════════════════
function extractAnalysisData(n8nData: any): any {
  if (n8nData.analysisData && typeof n8nData.analysisData === 'object' && n8nData.analysisData.traits) {
    return n8nData.analysisData
  }
  if (n8nData.analysisData && typeof n8nData.analysisData === 'string') {
    try {
      const cleaned = n8nData.analysisData
        .replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim()
      const first = cleaned.indexOf('{')
      const last = cleaned.lastIndexOf('}')
      if (first !== -1 && last > first) {
        const parsed = JSON.parse(cleaned.substring(first, last + 1))
        if (parsed && parsed.traits) return parsed
      }
    } catch (e) {}
  }
  for (const key of ['analysis', 'report', 'result', 'data', 'bigfive']) {
    const val = n8nData[key]
    if (val && typeof val === 'object' && val.traits) return val
    if (val && typeof val === 'string') {
      try { const p = JSON.parse(val); if (p && p.traits) return p } catch (_) {}
    }
  }
  if (n8nData.traits && Array.isArray(n8nData.traits)) return n8nData
  return null
}

// ══════════════════════════════════════════════
// GOOGLE STT
// ══════════════════════════════════════════════
async function googleSTT(audioBase64: string): Promise<string> {
  const cleanBase64 = audioBase64.replace(/^data:audio\/[^;]+;base64,/, '')
  const models = ['latest_long', 'latest_short', 'default']

  for (const model of models) {
    try {
      const resp = await fetchWithRetry(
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
        },
        { maxRetries: 0, timeoutMs: 15000, label: 'STT' }
      )
      if (!resp.ok) continue
      const data = await resp.json()
      const transcript = data.results
        ?.map((r: any) => r.alternatives?.[0]?.transcript || '')
        .join(' ').trim()
      if (transcript) return transcript
    } catch (err) {}
  }
  throw new Error('Transcription impossible — parlez plus fort (min 3 secondes)')
}

// ══════════════════════════════════════════════
// GOOGLE TTS
// ══════════════════════════════════════════════
async function googleTTS(text: string): Promise<string> {
  const resp = await fetchWithRetry(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${GOOGLE_TTS_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: { text: text.substring(0, 5000) },
        voice: { languageCode: 'fr-FR', name: 'fr-FR-Wavenet-D', ssmlGender: 'MALE' },
        audioConfig: { audioEncoding: 'MP3', speakingRate: 1.0, pitch: 0 },
      }),
    },
    { maxRetries: 1, timeoutMs: 15000, label: 'TTS' }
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