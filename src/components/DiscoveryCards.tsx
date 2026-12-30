import { useState, useMemo } from 'react';
import { Bus, ExternalLink, MapPin, Sparkles, Train, Utensils } from 'lucide-react';
import type { DiscoveryPayload, FoodCardItem, BusCardItem, TrainCardItem } from '../types/assistant';

interface DiscoveryCardsProps {
  discovery: DiscoveryPayload;
  onSelectBusMode: (mode: 'private' | 'government') => void;
}

export function DiscoveryCards({ discovery, onSelectBusMode }: DiscoveryCardsProps) {
  const [foodSortBy, setFoodSortBy] = useState<'nearest' | 'price'>('nearest');
  const [busSortBy, setBusSortBy] = useState<'timing' | 'price'>('timing');
  const [trainSortBy, setTrainSortBy] = useState<'timing' | 'price'>('timing');

  // 1. Food Cards
  const sortedFoodItems = useMemo(() => {
    const items = [...(discovery.foodItems ?? [])];
    if (foodSortBy === 'nearest') {
      return items.sort((a, b) => a.distanceKm - b.distanceKm);
    }
    return items.sort((a, b) => a.priceInr - b.priceInr);
  }, [discovery.foodItems, foodSortBy]);

  // 2. Bus Cards
  const sortedBusItems = useMemo(() => {
    const items = [...(discovery.busItems ?? [])];
    if (busSortBy === 'price') {
      return items.sort((a, b) => a.priceInr - b.priceInr);
    }
    return items.sort((a, b) => a.departureMinutes - b.departureMinutes);
  }, [discovery.busItems, busSortBy]);

  // 3. Train Cards
  const sortedTrainItems = useMemo(() => {
    const items = [...(discovery.trainItems ?? [])];
    if (trainSortBy === 'price') {
      return items.sort((a, b) => a.minPriceInr - b.minPriceInr);
    }
    return items.sort((a, b) => a.departureMinutes - b.departureMinutes);
  }, [discovery.trainItems, trainSortBy]);

  const handleOpenUrl = (url: string) => {
    if (window.AndroidBridge?.openExternalUrl) {
      window.AndroidBridge.openExternalUrl(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleOpenSwiggy = (item: FoodCardItem) => {
    const query = encodeURIComponent(item.name + ' ' + item.dish);
    if (window.AndroidBridge?.openExternalUrl) {
      window.AndroidBridge.openExternalUrl('https://swiggy.com' + query);
    } else {
      window.open(`https://www.swiggy.com/search?query=${query}`, '_blank', 'noopener,noreferrer');
    }
  };

  const handleOpenZomato = (item: FoodCardItem) => {
    const query = encodeURIComponent(item.name + ' ' + item.dish);
    if (window.AndroidBridge?.openExternalUrl) {
      window.AndroidBridge.openExternalUrl('https://zomato.com' + query);
    } else {
      window.open(`https://www.zomato.com/search?q=${query}`, '_blank', 'noopener,noreferrer');
    }
  };

  if (discovery.type === 'bus_choice') {
    return (
      <div className="mt-3 rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-4 shadow-[0_0_28px_rgba(34,211,238,0.14)]">
        <div className="flex items-center gap-2 border-b border-white/10 pb-2.5">
          <Bus className="h-4 w-4 text-cyan-300" aria-hidden="true" />
          <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
            {discovery.title || 'Select Bus Preference'}
          </span>
        </div>
        <p className="mt-2.5 text-xs text-slate-200">
          Would you like to search private travels or government buses (TNSTC / SETC / MTC) from{' '}
          <strong className="text-white">{discovery.origin}</strong> to{' '}
          <strong className="text-white">{discovery.destination}</strong>?
        </p>
        <div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => onSelectBusMode('private')}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-cyan-300/60 bg-cyan-400/20 px-4 py-3 text-xs font-semibold tracking-[0.06em] text-cyan-50 shadow-[0_0_16px_rgba(34,211,238,0.22)] transition-colors hover:bg-cyan-400/30"
          >
            <Bus className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            🚌 Private Bus
          </button>
          <button
            type="button"
            onClick={() => onSelectBusMode('government')}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-sky-300/60 bg-sky-400/20 px-4 py-3 text-xs font-semibold tracking-[0.06em] text-sky-50 shadow-[0_0_16px_rgba(56,189,248,0.22)] transition-colors hover:bg-sky-400/30"
          >
            <Sparkles className="h-4 w-4 text-sky-300" aria-hidden="true" />
            🏛️ Government Bus (TNSTC / SETC / MTC)
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3">
      {/* Food Discovery Cards */}
      {discovery.type === 'food' && (
        <div className="rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-4 shadow-[0_0_28px_rgba(34,211,238,0.14)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <Utensils className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
                {discovery.title || 'Nearby Restaurants'}
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-white/15 bg-black/50 p-0.5">
              <button
                type="button"
                onClick={() => setFoodSortBy('nearest')}
                aria-pressed={foodSortBy === 'nearest'}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
                  foodSortBy === 'nearest'
                    ? 'bg-cyan-400/25 text-cyan-100 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                📍 Nearest
              </button>
              <button
                type="button"
                onClick={() => setFoodSortBy('price')}
                aria-pressed={foodSortBy === 'price'}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
                  foodSortBy === 'price'
                    ? 'bg-cyan-400/25 text-cyan-100 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                💰 Price: Low → High
              </button>
            </div>
          </div>

          <div className="mt-3 grid gap-2.5">
            {sortedFoodItems.map((item, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2 rounded-xl border border-white/12 bg-black/45 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white">{item.name}</span>
                    <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                      ★ {item.rating}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-cyan-200">{item.dish}</p>
                  <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-300">
                    <span className="font-semibold text-emerald-300">₹{item.priceInr}</span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                      {item.distanceKm} km away
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenSwiggy(item)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-orange-400/40 bg-orange-500/15 px-3 py-1.5 text-[11px] font-semibold text-orange-200 transition-colors hover:bg-orange-500/25"
                  >
                    Swiggy ↗
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenZomato(item)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-200 transition-colors hover:bg-rose-500/25"
                  >
                    Zomato ↗
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bus Discovery Cards */}
      {discovery.type === 'bus' && (
        <div className="rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-4 shadow-[0_0_28px_rgba(34,211,238,0.14)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <Bus className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
                {discovery.title || `Buses (${discovery.busMode?.toUpperCase()})`}
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-white/15 bg-black/50 p-0.5">
              <button
                type="button"
                onClick={() => setBusSortBy('timing')}
                aria-pressed={busSortBy === 'timing'}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
                  busSortBy === 'timing'
                    ? 'bg-cyan-400/25 text-cyan-100 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                ⏰ Sort by Timing
              </button>
              <button
                type="button"
                onClick={() => setBusSortBy('price')}
                aria-pressed={busSortBy === 'price'}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
                  busSortBy === 'price'
                    ? 'bg-cyan-400/25 text-cyan-100 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                💰 Sort by Price
              </button>
            </div>
          </div>

          <div className="mt-3 grid gap-2.5">
            {sortedBusItems.map((bus, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2.5 rounded-xl border border-white/12 bg-black/45 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white">{bus.operator}</span>
                    <span className="rounded bg-cyan-400/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
                      {bus.busType}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-200">
                    <span className="text-emerald-300 font-semibold">
                      {bus.departure} → {bus.arrival}
                    </span>
                    <span>•</span>
                    <span className="font-bold text-cyan-300">₹{bus.priceInr}</span>
                  </div>
                  {bus.routeNote && (
                    <p className="mt-1 text-[11px] text-slate-400 italic">{bus.routeNote}</p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleOpenUrl(
                      discovery.busMode === 'government' ? 'https://tnstc.in' : 'https://redbus.in'
                    )
                  }
                  className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-300/40 bg-cyan-400/20 px-4 py-2 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-400/30"
                >
                  Book on {discovery.busMode === 'government' ? 'TNSTC' : 'RedBus'} ↗
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Train Discovery Cards */}
      {discovery.type === 'train' && (
        <div className="rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-4 shadow-[0_0_28px_rgba(34,211,238,0.14)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <Train className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
                {discovery.title || 'Indian Railways Trains'}
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-white/15 bg-black/50 p-0.5">
              <button
                type="button"
                onClick={() => setTrainSortBy('timing')}
                aria-pressed={trainSortBy === 'timing'}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
                  trainSortBy === 'timing'
                    ? 'bg-cyan-400/25 text-cyan-100 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                ⏰ Sort by Timing
              </button>
              <button
                type="button"
                onClick={() => setTrainSortBy('price')}
                aria-pressed={trainSortBy === 'price'}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
                  trainSortBy === 'price'
                    ? 'bg-cyan-400/25 text-cyan-100 shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                💰 Sort by Price
              </button>
            </div>
          </div>

          <div className="mt-3 grid gap-2.5">
            {sortedTrainItems.map((train, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2.5 rounded-xl border border-white/12 bg-black/45 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white">{train.trainName}</span>
                    <span className="rounded bg-sky-400/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200 tabular-nums">
                      #{train.trainNumber}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-200">
                    <span className="text-emerald-300 font-semibold">
                      {train.departure} → {train.arrival}
                    </span>
                    <span>•</span>
                    <span className="font-semibold text-cyan-200">{train.fares}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleOpenUrl('https://ixigo.com')}
                  className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-300/40 bg-cyan-400/20 px-4 py-2 text-xs font-semibold text-cyan-100 transition-colors hover:bg-cyan-400/30"
                >
                  Book on Ixigo ↗
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
