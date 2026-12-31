import { useState, useMemo, useEffect } from 'react';
import { ArrowLeftRight, Bus, ExternalLink, MapPin, Sparkles, Train, Utensils } from 'lucide-react';
import type { DiscoveryPayload, FoodCardItem } from '../types/assistant';

interface DiscoveryCardsProps {
  discovery: DiscoveryPayload;
  onSelectBusMode: (
    mode: 'private' | 'government',
    origin: string,
    destination: string
  ) => void;
}

export function DiscoveryCards({ discovery, onSelectBusMode }: DiscoveryCardsProps) {
  const [foodSortBy, setFoodSortBy] = useState<'nearest' | 'price'>('nearest');
  const [busSortBy, setBusSortBy] = useState<'timing' | 'price'>('timing');
  const [trainSortBy, setTrainSortBy] = useState<'timing' | 'price'>('timing');

  const [boardingPoint, setBoardingPoint] = useState<string>(discovery.origin ?? '');
  const [droppingPoint, setDroppingPoint] = useState<string>(discovery.destination ?? '');
  const [routeError, setRouteError] = useState<string | null>(null);

  useEffect(() => {
    setBoardingPoint(discovery.origin ?? '');
    setDroppingPoint(discovery.destination ?? '');
    setRouteError(null);
  }, [discovery.origin, discovery.destination]);

  // 1. Food Cards (strictly <= 10 km filter safety check)
  const sortedFoodItems = useMemo(() => {
    const items = [...(discovery.foodItems ?? [])].filter(
      (it) => typeof it.distanceKm !== 'number' || Number.isNaN(it.distanceKm) || it.distanceKm <= 10
    );
    if (foodSortBy === 'nearest') {
      return items.sort((a, b) => (a.distanceKm ?? 99) - (b.distanceKm ?? 99));
    }
    return items.sort((a, b) => (a.priceInr ?? 9999) - (b.priceInr ?? 9999));
  }, [discovery.foodItems, foodSortBy]);

  // 2. Bus Cards
  const sortedBusItems = useMemo(() => {
    const items = [...(discovery.busItems ?? [])];
    if (busSortBy === 'price') {
      return items.sort((a, b) => (a.priceInr ?? 9999) - (b.priceInr ?? 9999));
    }
    return items.sort((a, b) => (a.departureMinutes ?? 9999) - (b.departureMinutes ?? 9999));
  }, [discovery.busItems, busSortBy]);

  // 3. Train Cards
  const sortedTrainItems = useMemo(() => {
    const items = [...(discovery.trainItems ?? [])];
    if (trainSortBy === 'price') {
      return items.sort((a, b) => (a.minPriceInr ?? 9999) - (b.minPriceInr ?? 9999));
    }
    return items.sort((a, b) => (a.departureMinutes ?? 9999) - (b.departureMinutes ?? 9999));
  }, [discovery.trainItems, trainSortBy]);

  const handleOpenUrl = (url: string) => {
    if (window.AndroidBridge?.openExternalUrl) {
      window.AndroidBridge.openExternalUrl(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleOpenSwiggy = (item: FoodCardItem) => {
    const query = encodeURIComponent(`${item.name} ${item.dish}`.trim());
    handleOpenUrl(`https://www.swiggy.com/search?query=${query}`);
  };

  const handleOpenZomato = (item: FoodCardItem) => {
    const query = encodeURIComponent(`${item.name} ${item.dish}`.trim());
    handleOpenUrl(`https://www.zomato.com/search?q=${query}`);
  };

  const handleBusAction = (mode: 'private' | 'government') => {
    const from = boardingPoint.trim();
    const to = droppingPoint.trim();
    if (!from || !to) {
      setRouteError('Please enter both Boarding Point (From) and Dropping Point (To).');
      return;
    }
    setRouteError(null);
    onSelectBusMode(mode, from, to);
  };

  if (discovery.type === 'bus_choice') {
    return (
      <div className="mt-3 rounded-2xl border border-cyan-300/40 bg-[#07111C]/95 p-4 shadow-[0_0_28px_rgba(34,211,238,0.16)]">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2">
            <Bus className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
              {discovery.title || 'Interactive Bus Route Finder'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const prevFrom = boardingPoint;
              setBoardingPoint(droppingPoint);
              setDroppingPoint(prevFrom);
            }}
            title="Swap Boarding and Dropping"
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/15 bg-black/45 px-2 py-1 text-[10px] font-medium text-cyan-200 transition-colors hover:border-cyan-300/45 hover:text-white"
          >
            <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
            Swap
          </button>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold tracking-[0.08em] text-cyan-200/85 uppercase">
              Boarding Point (From)
            </span>
            <input
              type="text"
              value={boardingPoint}
              onChange={(e) => {
                setBoardingPoint(e.target.value);
                if (routeError) setRouteError(null);
              }}
              placeholder="e.g., Tindivanam"
              className="w-full rounded-xl border border-cyan-300/30 bg-black/55 px-3 py-2 text-xs text-white placeholder-slate-400 outline-none transition-colors focus:border-cyan-300 focus:ring-1 focus:ring-cyan-400/50"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold tracking-[0.08em] text-cyan-200/85 uppercase">
              Dropping Point (To)
            </span>
            <input
              type="text"
              value={droppingPoint}
              onChange={(e) => {
                setDroppingPoint(e.target.value);
                if (routeError) setRouteError(null);
              }}
              placeholder="e.g., Chennai / Tambaram"
              className="w-full rounded-xl border border-cyan-300/30 bg-black/55 px-3 py-2 text-xs text-white placeholder-slate-400 outline-none transition-colors focus:border-cyan-300 focus:ring-1 focus:ring-cyan-400/50"
            />
          </label>
        </div>

        {routeError && (
          <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-200">
            {routeError}
          </p>
        )}

        <div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => handleBusAction('private')}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-cyan-300/60 bg-cyan-400/20 px-4 py-3 text-xs font-semibold tracking-[0.06em] text-cyan-50 shadow-[0_0_16px_rgba(34,211,238,0.22)] transition-colors hover:bg-cyan-400/30"
          >
            🚌 Private Bus
          </button>
          <button
            type="button"
            onClick={() => handleBusAction('government')}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-sky-300/60 bg-sky-400/20 px-4 py-3 text-xs font-semibold tracking-[0.06em] text-sky-50 shadow-[0_0_16px_rgba(56,189,248,0.22)] transition-colors hover:bg-sky-400/30"
          >
            <Sparkles className="h-4 w-4 text-sky-300" aria-hidden="true" />
            🏛️ Government Bus (TNSTC / SETC)
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3">
      {/* Food Discovery Cards (<= 10 km from live GPS) */}
      {discovery.type === 'food' && (
        <div className="space-y-2.5">
          <div className="space-y-2 rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 px-4 py-3 shadow-[0_0_24px_rgba(34,211,238,0.12)]">
            {discovery.locationLabel && (
              <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-emerald-300/40 bg-emerald-400/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-200">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-emerald-300" aria-hidden="true" />
                <span className="truncate">Location: {discovery.locationLabel}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Utensils className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
                  {discovery.title || 'Nearby Food (Within 10 km)'}
                </span>
              </div>
              <div className="inline-flex rounded-lg border border-white/15 bg-black/55 p-0.5">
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
                  💰 Price
                </button>
              </div>
            </div>
          </div>

          <div className="grid gap-2.5">
            {sortedFoodItems.map((item, idx) => (
              <div
                key={`${item.name}-${idx}`}
                onClick={() => handleOpenSwiggy(item)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenSwiggy(item);
                  }
                }}
                className="flex cursor-pointer flex-col gap-2.5 rounded-2xl border border-cyan-300/25 bg-[#07111C]/90 p-3.5 shadow-[0_0_20px_rgba(34,211,238,0.08)] transition-colors hover:border-cyan-300/55 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-white">{item.name}</span>
                    {item.rating && (
                      <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                        ★ {item.rating}
                      </span>
                    )}
                    {item.area && (
                      <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] text-slate-300">
                        {item.area}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-cyan-200">{item.dish}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                    <span className="font-semibold text-emerald-300">₹{item.priceInr}</span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1 font-medium text-cyan-100">
                      <MapPin className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                      {item.distanceKm} km away
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenSwiggy(item);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-orange-400/45 bg-orange-500/15 px-3 py-1.5 text-[11px] font-semibold text-orange-200 transition-colors hover:bg-orange-500/25"
                  >
                    Swiggy ↗
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenZomato(item);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-400/45 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-200 transition-colors hover:bg-rose-500/25"
                  >
                    Zomato ↗
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bus Box Cards */}
      {discovery.type === 'bus' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 px-4 py-3 shadow-[0_0_24px_rgba(34,211,238,0.12)]">
            <div className="flex items-center gap-2">
              <Bus className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
                {discovery.title || `Buses (${discovery.busMode?.toUpperCase()})`}
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-white/15 bg-black/55 p-0.5">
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

          <div className="grid gap-2.5">
            {sortedBusItems.map((bus, idx) => (
              <div
                key={`${bus.operator}-${idx}`}
                onClick={() =>
                  handleOpenUrl(
                    discovery.busMode === 'government'
                      ? 'https://www.tnstc.in'
                      : 'https://www.redbus.in'
                  )
                }
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenUrl(
                      discovery.busMode === 'government'
                        ? 'https://www.tnstc.in'
                        : 'https://www.redbus.in'
                    );
                  }
                }}
                className="flex cursor-pointer flex-col gap-2.5 rounded-2xl border border-cyan-300/25 bg-[#07111C]/90 p-3.5 shadow-[0_0_20px_rgba(34,211,238,0.08)] transition-colors hover:border-cyan-300/55 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-white">{bus.operator}</span>
                    <span className="rounded bg-cyan-400/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
                      {bus.busType}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-200">
                    <span className="font-semibold text-emerald-300">
                      {bus.departure} → {bus.arrival}
                    </span>
                    <span>•</span>
                    <span className="font-bold text-cyan-300">₹{bus.priceInr}</span>
                  </div>
                  {bus.routeNote && (
                    <p className="mt-1 text-[11px] text-slate-400 italic">{bus.routeNote}</p>
                  )}
                </div>

                {discovery.busMode === 'government' ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenUrl('https://www.tnstc.in');
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sky-300/45 bg-sky-400/20 px-4 py-2 text-xs font-semibold text-sky-100 transition-colors hover:bg-sky-400/30"
                  >
                    TNSTC ↗
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenUrl('https://www.redbus.in');
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-400/45 bg-rose-500/15 px-3 py-2 text-[11px] font-semibold text-rose-100 transition-colors hover:bg-rose-500/25"
                    >
                      RedBus ↗
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenUrl('https://www.makemytrip.com/bus-tickets/');
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-300/45 bg-cyan-400/15 px-3 py-2 text-[11px] font-semibold text-cyan-100 transition-colors hover:bg-cyan-400/25"
                    >
                      MakeMyTrip ↗
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Train Discovery Cards */}
      {discovery.type === 'train' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 px-4 py-3 shadow-[0_0_24px_rgba(34,211,238,0.12)]">
            <div className="flex items-center gap-2">
              <Train className="h-4 w-4 text-cyan-300" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
                {discovery.title || 'Indian Railways Trains'}
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-white/15 bg-black/55 p-0.5">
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

          <div className="grid gap-2.5">
            {sortedTrainItems.map((train, idx) => (
              <div
                key={`${train.trainNumber}-${idx}`}
                className="flex flex-col gap-2.5 rounded-2xl border border-cyan-300/25 bg-[#07111C]/90 p-3.5 shadow-[0_0_20px_rgba(34,211,238,0.08)] sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white">{train.trainName}</span>
                    <span className="rounded bg-sky-400/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200 tabular-nums">
                      #{train.trainNumber}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-slate-200">
                    <span className="font-semibold text-emerald-300">
                      {train.departure} → {train.arrival}
                    </span>
                    <span>•</span>
                    <span className="font-semibold text-cyan-200">{train.fares}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleOpenUrl('https://www.ixigo.com/trains')}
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
