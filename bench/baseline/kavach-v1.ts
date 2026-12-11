// Baseline: Kavach's pressure-language check before this change (plain lowercase substring match). Kept only for benchmarks.
const PRESSURE = [
  'suspend', 'suspended', 'deactivat', 'blocked', 'will be blocked', 'arrest', 'police', 'legal action', 'within 24 hours',
  'immediately', 'urgent', 'last warning', 'penalty', 'cbi', 'customs', 'digital arrest', 'share otp', 'kyc expired',
  'निलंबित', 'बंद हो', 'ब्लॉक', 'गिरफ्तार', 'गिरफ़्तार', 'पुलिस', 'कानूनी कार्रवाई', 'तुरंत', '24 घंटे', 'जुर्माना', 'ओटीपी',
  'band ho', 'turant', 'giraftaar',
];
export function pressurePhrasesV1(text: string): string[] {
  const t = text.toLowerCase();
  return PRESSURE.filter((p) => t.includes(p.toLowerCase()));
}
