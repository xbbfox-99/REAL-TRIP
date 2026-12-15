import { collection, doc, setDoc, deleteDoc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { ItineraryItem } from '../types';

export interface ItineraryNote {
  id: string;
  tripId: string;
  dayIndex: number;
  itemIndex: number;
  itemTitle: string;
  note: string;
  updatedAt: string;
}

const LOCAL_STORAGE_KEY = 'itinerary_notes_cache_v1';

// Deterministic short hash for items without an explicit id
function hashTitle(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

// Stable note ID bound to item identity rather than mutable array index
export function getStableNoteId(tripId: string, dayIndex: number, item: Pick<ItineraryItem, 'id' | 'title'>): string {
  const key = item.id ? item.id : `t_${hashTitle(item.title.trim())}`;
  return `${tripId}_d${dayIndex}_${key}`;
}

// Find note for an item with backwards compatibility for legacy index-based IDs
export function findItemNote(
  notes: Record<string, ItineraryNote>,
  tripId: string,
  dayIndex: number,
  item: Pick<ItineraryItem, 'id' | 'title'>,
  itemIndex: number
): ItineraryNote | undefined {
  const stableId = getStableNoteId(tripId, dayIndex, item);
  if (notes[stableId]) return notes[stableId];

  // Match any existing note for the same trip/day/title (survives reordering & deletions)
  const byTitle = Object.values(notes).find(
    (n) => n.tripId === tripId && n.dayIndex === dayIndex && n.itemTitle === item.title
  );
  if (byTitle) return byTitle;

  // Fallback to legacy index-based note only if it doesn't belong to a different title
  const legacyId = `${tripId}_d${dayIndex}_i${itemIndex}`;
  const legacy = notes[legacyId];
  if (legacy && (!legacy.itemTitle || legacy.itemTitle === item.title)) {
    return legacy;
  }

  return undefined;
}

// Read from localStorage
export function getLocalNotes(): Record<string, ItineraryNote> {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    console.error('Error reading notes from localStorage:', e);
    return {};
  }
}

// Write to localStorage
export function saveLocalNotes(notes: Record<string, ItineraryNote>) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(notes));
  } catch (e) {
    console.error('Error saving notes to localStorage:', e);
  }
}

// Subscribe to notes for a specific trip (with Firestore real-time listener and LocalStorage fallback)
export function subscribeTripNotes(
  tripId: string,
  onUpdate: (notes: Record<string, ItineraryNote>) => void
): () => void {
  // Initial emit from localStorage filtered for current trip
  const initialLocal = getLocalNotes();
  const initialForTrip: Record<string, ItineraryNote> = {};
  for (const [k, v] of Object.entries(initialLocal)) {
    if (v && v.tripId === tripId) {
      initialForTrip[k] = v;
    }
  }
  onUpdate(initialForTrip);

  try {
    const q = query(collection(db, 'itineraryNotes'), where('tripId', '==', tripId));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      // Rebuild this trip's notes cleanly from Firestore so remote deletions are reflected
      const tripNotes: Record<string, ItineraryNote> = {};
      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data() as ItineraryNote;
        if (data && data.tripId === tripId) {
          tripNotes[docSnap.id] = { ...data, id: docSnap.id };
        }
      });

      // Preserve other trips' notes in localStorage while replacing current trip's entries
      const allLocal = getLocalNotes();
      const mergedLocal: Record<string, ItineraryNote> = {};
      for (const [k, v] of Object.entries(allLocal)) {
        if (v && v.tripId !== tripId) {
          mergedLocal[k] = v;
        }
      }
      Object.assign(mergedLocal, tripNotes);

      saveLocalNotes(mergedLocal);
      onUpdate(tripNotes);
    }, (err) => {
      console.warn('Firestore notes subscription fallback to local cache:', err);
      const cached = getLocalNotes();
      const fallback: Record<string, ItineraryNote> = {};
      for (const [k, v] of Object.entries(cached)) {
        if (v && v.tripId === tripId) fallback[k] = v;
      }
      onUpdate(fallback);
    });

    return unsubscribe;
  } catch (err) {
    console.warn('Firestore notes initialization error, using local notes:', err);
    return () => {};
  }
}

// Save or update a note (migrating legacy index-based ID to stable ID if needed)
export async function saveItineraryNote(
  tripId: string,
  dayIndex: number,
  itemIndex: number,
  item: Pick<ItineraryItem, 'id' | 'title'>,
  noteText: string,
  existingNoteId?: string
): Promise<ItineraryNote> {
  const noteId = getStableNoteId(tripId, dayIndex, item);
  const noteData: ItineraryNote = {
    id: noteId,
    tripId,
    dayIndex,
    itemIndex,
    itemTitle: item.title,
    note: noteText.trim(),
    updatedAt: new Date().toISOString()
  };

  // Update localStorage first (optimistic)
  const local = getLocalNotes();
  if (existingNoteId && existingNoteId !== noteId) {
    delete local[existingNoteId];
  }
  local[noteId] = noteData;
  saveLocalNotes(local);

  // Sync to Firestore
  try {
    const docRef = doc(db, 'itineraryNotes', noteId);
    await setDoc(docRef, noteData);
    if (existingNoteId && existingNoteId !== noteId) {
      await deleteDoc(doc(db, 'itineraryNotes', existingNoteId)).catch(() => {});
    }
  } catch (e) {
    console.warn('Firestore note save failed, persisted locally:', e);
  }

  return noteData;
}

// Delete a note
export async function deleteItineraryNote(noteId: string): Promise<void> {
  // Remove from localStorage
  const local = getLocalNotes();
  delete local[noteId];
  saveLocalNotes(local);

  // Delete from Firestore
  try {
    const docRef = doc(db, 'itineraryNotes', noteId);
    await deleteDoc(docRef);
  } catch (e) {
    console.warn('Firestore note delete failed, removed locally:', e);
  }
}
