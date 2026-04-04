import type { CollectionConfig } from 'payload'

export const AnalysePersonnalite: CollectionConfig = {
  slug: 'analyse-personnalite',
  labels: {
    singular: 'Analyse de Personnalité',
    plural: 'Analyses de Personnalité',
  },
  admin: {
    useAsTitle: 'reference',
    defaultColumns: ['reference', 'user', 'date', 'confidenceLevel'],
    group: 'Entretiens',
  },
  access: {
    read: ({ req: { user } }) => {
      if (!user) return false
      if (user.role === 'admin') return true
      return { user: { equals: user.id } }
    },
    create: () => true,
    update: ({ req: { user } }) => {
      if (!user) return false
      if (user.role === 'admin') return true
      return { user: { equals: user.id } }
    },
    delete: ({ req: { user } }) => {
      if (!user) return false
      return user.role === 'admin'
    },
  },
  fields: [
    // ── MÉTADONNÉES ──
    {
      name: 'reference',
      type: 'text',
      required: true,
      admin: { description: 'Référence unique (ex: BIG5-2026-0001)' },
    },
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
    },
    {
      name: 'date',
      type: 'date',
      required: true,
      defaultValue: () => new Date().toISOString(),
      admin: { date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'confidenceLevel',
      type: 'select',
      options: [
        { label: 'Élevé', value: 'eleve' },
        { label: 'Moyen', value: 'moyen' },
        { label: 'Modéré', value: 'modere' },
      ],
      defaultValue: 'moyen',
    },
    {
      name: 'sessionId',
      type: 'text',
    },

    // ── CONVERSATION COMPLÈTE (avec émotions) ──
    {
      name: 'conversation',
      type: 'array',
      label: 'Conversation',
      admin: { description: 'Historique complet avec analyse émotionnelle' },
      fields: [
        {
          name: 'role',
          type: 'select',
          required: true,
          options: [
            { label: 'Assistant IA', value: 'ai' },
            { label: 'Étudiant', value: 'human' },
          ],
        },
        {
          name: 'message',
          type: 'textarea',
          required: true,
        },
        {
          name: 'time',
          type: 'text',
        },
        {
          name: 'emotion',
          type: 'select',
          admin: { description: 'Émotion détectée (réponses étudiant uniquement)' },
          options: [
            { label: '😊 Joie', value: 'joie' },
            { label: '😟 Anxiété', value: 'anxiete' },
            { label: '😐 Neutre', value: 'neutre' },
            { label: '😠 Frustration', value: 'frustration' },
            { label: '🤔 Hésitation', value: 'hesitation' },
            { label: '😌 Confiance', value: 'confiance' },
            { label: '😢 Tristesse', value: 'tristesse' },
            { label: '🤗 Enthousiasme', value: 'enthousiasme' },
          ],
        },
        {
          name: 'emotionScore',
          type: 'number',
          min: -1,
          max: 1,
          admin: { description: 'Score émotionnel : -1 (négatif) à 1 (positif)' },
        },
        {
          name: 'source',
          type: 'select',
          options: [
            { label: 'Texte', value: 'text' },
            { label: 'Voix', value: 'voice' },
          ],
          defaultValue: 'text',
        },
      ],
    },

    // ── TRAITS BIG FIVE (avec confiance par trait) ──
    {
      name: 'traits',
      type: 'array',
      label: 'Traits Big Five (OCEAN)',
      minRows: 5,
      maxRows: 5,
      fields: [
        {
          name: 'name',
          type: 'select',
          required: true,
          options: [
            { label: 'Ouverture', value: 'Ouverture' },
            { label: 'Conscienciosité', value: 'Conscienciosité' },
            { label: 'Extraversion', value: 'Extraversion' },
            { label: 'Agréabilité', value: 'Agréabilité' },
            { label: 'Neuroticisme', value: 'Neuroticisme' },
          ],
        },
        {
          name: 'score',
          type: 'number',
          required: true,
          min: 1,
          max: 10,
        },
        {
          name: 'analysis',
          type: 'textarea',
        },
        {
          name: 'interpretation',
          type: 'textarea',
        },
        {
          name: 'confidence',
          type: 'select',
          admin: { description: 'Niveau de confiance pour ce trait' },
          options: [
            { label: '🟢 Élevé', value: 'eleve' },
            { label: '🟡 Moyen', value: 'moyen' },
            { label: '🔴 Faible', value: 'faible' },
          ],
          defaultValue: 'moyen',
        },
        {
          name: 'confidenceReason',
          type: 'text',
          admin: { description: 'Justification du niveau de confiance' },
        },
        {
          name: 'observedIndicators',
          type: 'array',
          label: 'Indicateurs observés',
          maxRows: 5,
          fields: [
            { name: 'indicator', type: 'text' },
          ],
        },
      ],
    },

    // ── PROFIL ÉMOTIONNEL GLOBAL ──
    {
      name: 'emotionalProfile',
      type: 'group',
      label: 'Profil émotionnel',
      fields: [
        {
          name: 'dominantEmotion',
          type: 'text',
          admin: { description: 'Émotion dominante pendant l\'entretien' },
        },
        {
          name: 'emotionalStability',
          type: 'number',
          min: 1,
          max: 10,
          admin: { description: '1=très variable, 10=très stable' },
        },
        {
          name: 'emotionalSummary',
          type: 'textarea',
          admin: { description: 'Résumé du parcours émotionnel' },
        },
      ],
    },

    // ── RÉSUMÉ ──
    { name: 'overview', type: 'textarea', label: 'Vue d\'ensemble' },
    { name: 'dominantStrengths', type: 'textarea', label: 'Forces dominantes' },
    { name: 'watchPoints', type: 'textarea', label: 'Points de vigilance' },
    { name: 'relationalStyle', type: 'textarea', label: 'Style relationnel' },

    // ── RECOMMANDATIONS ──
    {
      name: 'recommendations',
      type: 'array',
      label: 'Recommandations',
      maxRows: 5,
      fields: [
        { name: 'text', type: 'textarea', required: true },
      ],
    },

    // ── CONCLUSION ──
    { name: 'conclusion', type: 'textarea', label: 'Conclusion générale' },
  ],
}