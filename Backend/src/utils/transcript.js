import { YoutubeTranscript } from 'youtube-transcript';

const TRANSCRIPT_CACHE_MAX = 200;
const TRANSCRIPT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

const transcriptCache = new Map();
const inFlightTranscripts = new Map();

function getCachedTranscript(videoId) {
  const entry = transcriptCache.get(videoId);
  if (!entry) return null;

  if (Date.now() > entry.expiresAt) {
    transcriptCache.delete(videoId);
    return null;
  }

  // Refresh LRU order
  transcriptCache.delete(videoId);
  transcriptCache.set(videoId, entry);
  return entry.value;
}

function setCachedTranscript(videoId, value) {
  if (transcriptCache.has(videoId)) {
    transcriptCache.delete(videoId);
  } else if (transcriptCache.size >= TRANSCRIPT_CACHE_MAX) {
    const oldestKey = transcriptCache.keys().next().value;
    if (oldestKey !== undefined) {
      transcriptCache.delete(oldestKey);
    }
  }

  transcriptCache.set(videoId, {
    value,
    expiresAt: Date.now() + TRANSCRIPT_CACHE_TTL_MS
  });
}

/**
 * Fetches the transcript for a given YouTube Video ID.
 * Concatenates the pieces into a single readable string with bounded TTL caching.
 * @param {string} videoId 
 * @returns {Promise<string>}
 */
export async function getYoutubeTranscript(videoId) {
  if (!videoId) {
    throw new Error("Could not retrieve transcript: Video ID is required");
  }

  const cached = getCachedTranscript(videoId);
  if (cached !== null) {
    return cached;
  }

  if (inFlightTranscripts.has(videoId)) {
    return inFlightTranscripts.get(videoId);
  }

  const fetchPromise = (async () => {
    try {
      const transcriptPieces = await YoutubeTranscript.fetchTranscript(videoId);
      if (!transcriptPieces || transcriptPieces.length === 0) {
        throw new Error("No transcript found for this video.");
      }

      // Map and join text pieces with timestamp markers every ~30 seconds
      let formattedTranscript = "";
      let lastTimestampSec = -30;

      transcriptPieces.forEach(item => {
        const cleanText = item.text
          .replace(/&amp;/g, '&')
          .replace(/&#39;/g, "'")
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>');

        // Convert offset (ms or s) to total seconds
        const rawOffset = Number(item.offset || 0);
        const offsetSec = Math.floor(rawOffset > 5000 ? rawOffset / 1000 : rawOffset);

        // Inject timestamp marker every 30 seconds
        if (offsetSec - lastTimestampSec >= 30 || lastTimestampSec === -30) {
          const hrs = Math.floor(offsetSec / 3600);
          const mins = Math.floor((offsetSec % 3600) / 60);
          const secs = offsetSec % 60;
          const timeStr = hrs > 0
            ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
            : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

          formattedTranscript += `\n[${timeStr}] `;
          lastTimestampSec = offsetSec;
        }

        formattedTranscript += `${cleanText} `;
      });

      const result = formattedTranscript.trim();
      setCachedTranscript(videoId, result);
      return result;
    } catch (error) {
      console.error(`Error fetching transcript for video ${videoId}:`, error.message);
      throw new Error(`Could not retrieve transcript: ${error.message}`);
    } finally {
      inFlightTranscripts.delete(videoId);
    }
  })();

  inFlightTranscripts.set(videoId, fetchPromise);
  return fetchPromise;
}
