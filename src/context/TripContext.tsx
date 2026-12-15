import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { collection, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { TripConfig, Day, ItineraryItem } from '../types';
import { TRIPS } from '../constants';

interface TripContextType {
  currentTripId: string;
  currentTrip: TripConfig;
  setTripId: (id: string) => void;
  allTrips: TripConfig[];
  addItineraryItem: (tripId: string, dayIndex: number, newItem: ItineraryItem) => void;
  updateItineraryItem: (tripId: string, dayIndex: number, itemIndex: number, updatedItem: ItineraryItem) => void;
  deleteItineraryItem: (tripId: string, dayIndex: number, itemIndex: number) => void;
  moveItineraryItem: (tripId: string, dayIndex: number, itemIndex: number, direction: 'up' | 'down') => void;
  resetItineraryDay: (tripId: string, dayIndex: number) => void;
}

const TripContext = createContext<TripContextType | undefined>(undefined);

const LOCAL_STORAGE_CUSTOM_DAYS = 'trip_custom_days_v2';
const ALL_TRIPS_LIST = Object.values(TRIPS);

export const TripProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentTripId, setCurrentTripId] = useState<string>(() => {
    const saved = localStorage.getItem('active_trip_id');
    return saved && TRIPS[saved] ? saved : 'jeju';
  });

  const [customDaysMap, setCustomDaysMap] = useState<Record<string, Day[]>>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_CUSTOM_DAYS);
      if (saved) {
        return JSON.parse(saved);
      }
    } catch (e) {
      console.error('Failed to parse custom days from localStorage:', e);
    }
    return {};
  });

  const customDaysMapRef = useRef(customDaysMap);
  customDaysMapRef.current = customDaysMap;

  // 1. Subscribe to Firestore real-time itinerary updates for multi-device sync
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'itineraries'), (snapshot) => {
      const remoteDaysMap: Record<string, Day[]> = {};
      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data();
        if (data.days && Array.isArray(data.days)) {
          remoteDaysMap[docSnap.id] = data.days;
        }
      });

      if (Object.keys(remoteDaysMap).length > 0) {
        setCustomDaysMap((prev) => ({
          ...prev,
          ...remoteDaysMap
        }));
      }
    }, (err) => {
      console.warn("Firestore itineraries snapshot error (will use local cache):", err);
    });

    return () => unsub();
  }, []);

  // 2. Save customDaysMap to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_STORAGE_CUSTOM_DAYS, JSON.stringify(customDaysMap));
    } catch (e) {
      console.error('Failed to save custom days to localStorage:', e);
    }
  }, [customDaysMap]);

  // Helper to update state cleanly (pure updater) and sync to Firestore outside the updater
  const updateDaysForTrip = useCallback((tripId: string, mutator: (days: Day[]) => Day[]) => {
    const targetBaseTrip = TRIPS[tripId] || TRIPS.osaka;
    const baseDays = customDaysMapRef.current[tripId] || targetBaseTrip.days;

    // Deep copy to prevent accidental mutation of previous state
    const nextDays: Day[] = JSON.parse(JSON.stringify(baseDays));
    const updatedDays = mutator(nextDays);

    setCustomDaysMap((prev) => ({
      ...prev,
      [tripId]: updatedDays
    }));

    // Sync to Firestore outside the React state updater to avoid duplicate writes in StrictMode
    setDoc(doc(db, 'itineraries', tripId), {
      days: updatedDays,
      updatedAt: new Date().toISOString()
    }, { merge: true }).catch((err) => {
      console.error("Failed to sync trip days to Firestore:", err);
    });
  }, []);

  const trip: TripConfig = useMemo(() => {
    const baseTrip = TRIPS[currentTripId] || TRIPS.osaka;
    return {
      ...baseTrip,
      days: customDaysMap[currentTripId] || baseTrip.days
    };
  }, [currentTripId, customDaysMap]);

  const setTripId = useCallback((id: string) => {
    if (TRIPS[id]) {
      setCurrentTripId(id);
      localStorage.setItem('active_trip_id', id);
    }
  }, []);

  const addItineraryItem = useCallback((tripId: string, dayIndex: number, newItem: ItineraryItem) => {
    updateDaysForTrip(tripId, (days) => {
      if (days[dayIndex]) {
        days[dayIndex].items.push(newItem);
      }
      return days;
    });
  }, [updateDaysForTrip]);

  const updateItineraryItem = useCallback((tripId: string, dayIndex: number, itemIndex: number, updatedItem: ItineraryItem) => {
    updateDaysForTrip(tripId, (days) => {
      if (days[dayIndex] && days[dayIndex].items[itemIndex]) {
        days[dayIndex].items[itemIndex] = updatedItem;
      }
      return days;
    });
  }, [updateDaysForTrip]);

  const deleteItineraryItem = useCallback((tripId: string, dayIndex: number, itemIndex: number) => {
    updateDaysForTrip(tripId, (days) => {
      if (days[dayIndex]) {
        days[dayIndex].items = days[dayIndex].items.filter((_, idx) => idx !== itemIndex);
      }
      return days;
    });
  }, [updateDaysForTrip]);

  const moveItineraryItem = useCallback((tripId: string, dayIndex: number, itemIndex: number, direction: 'up' | 'down') => {
    updateDaysForTrip(tripId, (days) => {
      if (days[dayIndex]) {
        const items = days[dayIndex].items;
        const targetIndex = direction === 'up' ? itemIndex - 1 : itemIndex + 1;
        if (targetIndex >= 0 && targetIndex < items.length) {
          const temp = items[itemIndex];
          items[itemIndex] = items[targetIndex];
          items[targetIndex] = temp;
        }
      }
      return days;
    });
  }, [updateDaysForTrip]);

  const resetItineraryDay = useCallback((tripId: string, dayIndex: number) => {
    updateDaysForTrip(tripId, (days) => {
      const targetBaseTrip = TRIPS[tripId] || TRIPS.osaka;
      if (days[dayIndex] && targetBaseTrip.days[dayIndex]) {
        days[dayIndex] = JSON.parse(JSON.stringify(targetBaseTrip.days[dayIndex]));
      }
      return days;
    });
  }, [updateDaysForTrip]);

  const contextValue = useMemo<TripContextType>(() => ({
    currentTripId,
    currentTrip: trip,
    setTripId,
    allTrips: ALL_TRIPS_LIST,
    addItineraryItem,
    updateItineraryItem,
    deleteItineraryItem,
    moveItineraryItem,
    resetItineraryDay
  }), [
    currentTripId,
    trip,
    setTripId,
    addItineraryItem,
    updateItineraryItem,
    deleteItineraryItem,
    moveItineraryItem,
    resetItineraryDay
  ]);

  return (
    <TripContext.Provider value={contextValue}>
      {children}
    </TripContext.Provider>
  );
};

export const useTrip = (): TripContextType => {
  const context = useContext(TripContext);
  if (!context) {
    throw new Error('useTrip must be used within a TripProvider');
  }
  return context;
};
