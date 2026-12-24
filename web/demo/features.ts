/** The inputs of the context model, in the order it was trained with, and their names in the match note. */
export const LABELS: Record<string, string> = {
  is_home: "home advantage",
  rest_own: "rest days",
  rest_opp: "opponent rest",
  travel_km: "travel distance",
  tz_shift: "time-zone shift",
  venue_altitude: "altitude",
  altitude_unaccustomed: "altitude for a sea-level team",
  venue_turf: "artificial turf",
  own_home_turf: "turf familiarity",
  knockout: "playoff knockout",
  season_progress: "season phase",
  games_last_10d_own: "congestion",
  games_last_10d_opp: "opponent congestion",
  midweek: "midweek game",
  cross_conference: "cross-conference trip",
};
export const FEATURES = Object.keys(LABELS);
