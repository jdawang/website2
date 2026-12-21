# Build the static data files for the zoning rollback scenario explorer (../index.qmd).
#
# Run manually, from this directory, when you want newer permits:
#   cd projects/rs-rollback-scenarios/_build
#   EDMONTON_BP_CACHE_PATH=~/edmonton-bp-cache Rscript build_data.R
#
# The permit pipeline is copied from blog/2026/rs-zone-amendments/index.qmd so the
# explorer's default scenario reproduces that post's numbers. Instead of testing
# each permit against one fixed transit area, this script records each permit's
# distance to every kind of transit; ../rules.js re-runs the post's test in the
# browser for whatever scenario the reader picks. The page has no R, so CI never
# runs this. It asserts aggressively: a bad file is worse than a failed build.

suppressMessages({
  library(tidyverse)
  library(sf)
  library(jsonlite)
  library(jdawangHelpers)
})

# ---- config ------------------------------------------------------------------
PERMITS_AS_OF <- as.Date("2026-12-05") # must match the post's permits_as_of
METRIC <- 3776 # NAD83 / Alberta 3TM, metres (same as the post)
OOP <- as.Date("2020-07-02") # open option parking
TYPES <- c("Backyard House", "Duplex to Fourplex", "Fiveplex to Eightplex")
DATA <- "../../../data"
POST <- "../../../blog/2026/rs-zone-amendments"
INFILL <- "../../infill-dashboard"
OUT <- ".."
BP_CACHE <- path.expand(Sys.getenv("EDMONTON_BP_CACHE_PATH"))
stopifnot("set EDMONTON_BP_CACHE_PATH" = nzchar(BP_CACHE))
# Published numbers from the post; the build fails if the data drifts from them.
# Set to NULL when you deliberately refresh permits (and update the post).
EXPECT_HOMES <- 10375
EXPECT_RF3_PARCELS <- 18002

options(
  cancensus.api_key = Sys.getenv("CM_API_KEY"),
  cancensus.cache_path = Sys.getenv("CM_CACHE_PATH"),
  tongfen.cache_path = Sys.getenv("TONGFEN_CACHE_PATH"),
  nextzen_API_key = Sys.getenv("NEXTZEN_API_KEY")
)

# ---- 1. layers ---------------------------------------------------------------
read_layer <- function(name) st_read(file.path(POST, "layers", paste0(name, ".geojson")), quiet = TRUE)
union_metric <- function(x) {
  x |> st_transform(METRIC) |> st_make_valid() |> st_union() |> st_make_valid()
}
rs_union <- union_metric(read_layer("rs_zoning"))
app_i <- union_metric(read_layer("appendix_i_rf3"))
app_ii <- union_metric(read_layer("appendix_ii_mno"))
app_iii <- union_metric(read_layer("appendix_iii_rmh"))
ta_150 <- union_metric(read_layer("appendix_iv_transit_avenues_150m"))
main_streets <- union_metric(read_layer("parking_max_main_streets"))

split_by <- function(pieces, poly, flag) {
  inside <- st_intersection(pieces, poly)
  outside <- st_difference(pieces, poly)
  bind_rows(mutate(inside, "{flag}" := TRUE), mutate(outside, "{flag}" := FALSE)) |>
    filter(!st_is_empty(geometry)) |>
    st_collection_extract("POLYGON")
}
# Same split as the post, minus transit: that is measured per permit instead.
pieces <- st_sf(geometry = rs_union) |>
  split_by(app_iii, "in_app_iii") |>
  split_by(app_i, "in_app_i") |>
  split_by(app_ii, "in_app_ii") |>
  mutate(
    base = case_when(in_app_iii ~ 2L, in_app_i ~ 1L, .default = 0L) # 0 rest of RS, 1 former RF3, 2 former RMH
  )
stopifnot("pieces don't add up to RS area" =
  abs(as.numeric(sum(st_area(pieces)) / st_area(rs_union)) - 1) < 0.001)
piece_cols <- c("base", "in_app_ii")

# ---- 2. transit --------------------------------------------------------------
GTFS <- file.path(DATA, "ca-alberta-edmonton-transit-system-gtfs-714.zip")
future_stops <- read_sf(file.path(DATA, "future_lrt_stops.geojson"), quiet = TRUE) |>
  filter(!(stop_name %in% c("Castle Downs Station", "145 Ave Station", "137 Ave Station", "132 Ave Station")))
lrt <- load_edmonton_transit_stops(
  gtfs_path = GTFS, service_date = as.Date("2023-11-09"),
  future_stops = future_stops, crs = METRIC
)
lrt_open <- filter(lrt, status == "existing")
lrt_future <- filter(lrt, status == "future")
stopifnot(nrow(lrt_open) > 20, nrow(lrt_future) > 5)

fbus <- get_edmonton_frequent_bus_stops(
  gtfs_path = GTFS, service_date = as.Date("2023-11-09"), crs = METRIC
)
# Frequent routes: the infill dashboard's lines (GTFS shapes for routes 1-9 clipped
# to within 250 m of a frequent stop). A transit avenue is land within 150 m.
fbus_lines <- read_sf(file.path(INFILL, "fbus-lines.geojson"), quiet = TRUE) |>
  st_transform(METRIC) |>
  st_union()
fbus_route_150 <- st_buffer(fbus_lines, 150)

# City Plan nodes and corridors: class 1 = secondary corridor or district node,
# 2 = primary corridor, major node or Centre City. Overlaps take the highest class.
nc_raw <- read_sf(file.path(DATA, "Nodes_and_Corridors_20260114.geojson"), quiet = TRUE) |>
  st_transform(METRIC) |>
  st_make_valid() |>
  mutate(nc = if_else(type %in% c("Primary Corridor", "Major Node", "Centre City"), 2L, 1L))
stopifnot("unexpected nodes and corridors types" =
  all(nc_raw$type %in% c("Secondary Corridor", "District Node", "Primary Corridor", "Major Node", "Centre City")))
nc_1 <- st_union(nc_raw)
nc_2 <- st_union(filter(nc_raw, nc == 2L))

# Measurements for points (an sf in METRIC): distances in whole metres, and flags
transit_measures <- function(pts) {
  dist_to <- function(stops) {
    as.integer(round(as.numeric(st_distance(pts, stops[st_nearest_feature(pts, stops), ], by_element = TRUE))))
  }
  inside <- function(poly) lengths(st_intersects(pts, poly)) > 0
  pts |>
    mutate(
      d_lrt = dist_to(lrt_open),
      d_lrtf = dist_to(lrt_future),
      d_fs = dist_to(fbus),
      ta = inside(ta_150),
      ms = inside(main_streets),
      fr = inside(fbus_route_150),
      nc = case_when(inside(nc_2) ~ 2L, inside(nc_1) ~ 1L, .default = 0L)
    )
}

# ---- 3. permits (copied from the post) ----------------------------------------
property_roll <- get_edmonton_property_information(cache_dir = BP_CACHE)

bp <- get_edmonton_building_permit_data(
  cache_dir = BP_CACHE, end_date = format(PERMITS_AS_OF)
) |>
  mutate(permit_id = row_number()) |>
  filter_edmonton_residential() |>
  filter(units_added >= 1, work_type != "(04) Excavation") |>
  add_edmonton_project_type() |>
  add_edmonton_suite_info() |>
  add_edmonton_neighbourhood_type() |>
  st_transform(METRIC)
stopifnot(max(bp$date_issued) <= PERMITS_AS_OF)

rolls <- bind_rows(
  get_edmonton_assessment_history(cache_dir = BP_CACHE, years = 2015:2025),
  mutate(property_roll, assessment_year = 2026L)
) |>
  mutate(assessment_year = as.integer(assessment_year)) |>
  filter(is.finite(lot_size), lot_size > 0)
last_roll_year <- max(rolls$assessment_year)

property_points <- property_roll |>
  filter(!is.na(latitude), !is.na(longitude)) |>
  distinct(account_number, .keep_all = TRUE) |>
  select(account_number, latitude, longitude)

place_permits <- function(permits) {
  no_coords <- st_is_empty(permits)
  placed <- permits[no_coords, ] |>
    st_drop_geometry() |>
    match_permits_to_parcels(property_roll) |>
    left_join(property_points, by = join_by(account_number)) |>
    st_as_sf(coords = c("longitude", "latitude"), crs = 4326, na.fail = FALSE) |>
    st_transform(METRIC) |>
    select(-account_number, -match_method, -match_dist_m)
  bind_rows(permits[!no_coords, ], placed)
}

nearest_within <- function(x, y, max_m) {
  nearest <- st_nearest_feature(x, y)
  dist_m <- as.numeric(st_distance(x, y[nearest, ], by_element = TRUE))
  if_else(dist_m <= max_m, nearest, NA_integer_)
}

# Base area of each permit. Points just off RS land are moved onto the nearest RS
# piece within 25 m (as the post does), so their transit distances are measured
# from where the post places them.
categorize_permits <- function(permits) {
  permits <- st_join(permits, select(pieces, all_of(piece_cols)), join = st_intersects)
  off_rs <- which(is.na(permits$base) & !st_is_empty(permits))
  if (length(off_rs) > 0) {
    snapped <- nearest_within(permits[off_rs, ], pieces, 25)
    snap <- !is.na(snapped)
    permits[off_rs[snap], piece_cols] <- st_drop_geometry(pieces[snapped[snap], piece_cols])
    moved <- st_nearest_points(permits[off_rs[snap], ], pieces[snapped[snap], ], pairwise = TRUE) |>
      st_cast("POINT")
    st_geometry(permits)[off_rs[snap]] <- st_sfc(moved[seq(2, length(moved), by = 2)], crs = METRIC)
  }
  permits
}

add_lot_size <- function(permits) {
  permits |>
    mutate(roll_year = pmin(year(date_issued), last_roll_year)) |>
    group_split(roll_year) |>
    map(function(p) {
      roll <- rolls |> filter(assessment_year == p$roll_year[1])
      p |>
        match_permits_to_parcels(roll) |>
        left_join(
          roll |> distinct(account_number, .keep_all = TRUE) |> select(account_number, lot_size),
          by = join_by(account_number)
        ) |>
        select(-match_method, -match_dist_m)
    }) |>
    bind_rows()
}

permits <- bp |>
  filter(
    date_issued >= OOP,
    project_type %in% TYPES,
    str_detect(str_squish(zoning), "^RS(\\s*,\\s*RS)*$")
  ) |>
  place_permits() |>
  categorize_permits() |>
  add_lot_size()
n_unplaced <- sum(is.na(permits$base))
permits <- permits |> filter(!is.na(base))
message("permits placed on RS land: ", nrow(permits), " (", n_unplaced, " left out)")
permits <- transit_measures(permits)

# ---- 4. permit arrays ----------------------------------------------------------
pt_ll <- permits |> st_transform(4326)
xy <- st_coordinates(pt_ll)
permits <- permits |>
  mutate(
    lon = xy[, 1], lat = xy[, 2],
    is_backyard = project_type == "Backyard House",
    principal = if_else(is_backyard, 0, pmax(units_added - num_secondary_suites, 1)),
    ym = year(date_issued) * 100L + month(date_issued)
  )
# Mirror the post: a single detached permit is the only form the former RMH allows
nb_levels <- sort(unique(na.omit(permits$neighbourhood)))
pj_levels <- TYPES

x0 <- floor(min(permits$lon) * 100) / 100
y0 <- floor(min(permits$lat) * 100) / 100
S <- 1e5

permits <- st_drop_geometry(permits)
permits_json <- list(
  meta = list(
    as_of = format(PERMITS_AS_OF),
    left_out = n_unplaced,
    types = pj_levels,
    neighbourhoods = nb_levels
  ),
  x0 = x0, y0 = y0, s = S,
  ym = permits$ym,
  type = match(permits$project_type, pj_levels) - 1L,
  nb = match(permits$neighbourhood, nb_levels) - 1L,
  homes = as.integer(permits$units_added),
  principal = as.integer(permits$principal),
  row = as.integer(str_detect(permits$building_type, "Row House")),
  multi = as.integer(str_detect(permits$building_type, "Apartment")),
  duplex = as.integer(str_detect(permits$building_type, "^Duplex")),
  sd = as.integer(permits$building_type == "Single Detached House (110)"),
  base = permits$base,
  app2 = as.integer(permits$in_app_ii),
  lot = round(permits$lot_size, 1),
  d_lrt = permits$d_lrt, d_lrtf = permits$d_lrtf, d_fs = permits$d_fs,
  ta = as.integer(permits$ta), ms = as.integer(permits$ms),
  fr = as.integer(permits$fr), nc = permits$nc,
  x = as.integer(round((permits$lon - x0) * S)),
  y = as.integer(round((permits$lat - y0) * S))
)
n <- nrow(permits)
stopifnot(
  "arrays not aligned" = all(lengths(permits_json[c("ym", "type", "nb", "homes", "principal", "row", "multi", "duplex",
    "sd", "base", "app2", "lot", "d_lrt", "d_lrtf", "d_fs", "ta", "ms", "fr", "nc", "x", "y")]) == n),
  "missing distance" = !anyNA(c(permits$d_lrt, permits$d_lrtf, permits$d_fs, permits$nc, permits$base)),
  "permit outside Edmonton" = all(between(permits$lon, -113.8, -113.2), between(permits$lat, 53.3, 53.8))
)
if (!is.null(EXPECT_HOMES)) {
  stopifnot("homes since open option parking differ from the post" = sum(permits$units_added) == EXPECT_HOMES)
}

# ---- 5. parcel coverage --------------------------------------------------------
bucket <- function(d) case_when(d <= 400 ~ 1L, d <= 600 ~ 2L, d <= 800 ~ 3L, .default = 4L)
parcels <- property_roll |>
  filter(zoning == "RS", !is.na(latitude), !is.na(longitude)) |>
  st_as_sf(coords = c("longitude", "latitude"), crs = 4326) |>
  st_transform(METRIC) |>
  st_join(select(pieces, all_of(piece_cols)), join = st_intersects) |>
  filter(!is.na(base)) |>
  transit_measures() |>
  st_drop_geometry() |>
  mutate(b_lrt = bucket(d_lrt), b_lrtf = bucket(d_lrtf), b_fs = bucket(d_fs))
parcel_codes <- parcels |>
  count(base, app2 = as.integer(in_app_ii), b_lrt, b_lrtf, b_fs,
    ta = as.integer(ta), ms = as.integer(ms), fr = as.integer(fr), nc)
parcel_codes_json <- as.list(parcel_codes)
stopifnot("parcel counts don't add up" = sum(parcel_codes$n) == nrow(parcels))
if (!is.null(EXPECT_RF3_PARCELS)) {
  stopifnot("former RF3 parcels differ from the post" = sum(parcel_codes$n[parcel_codes$base == 1L]) == EXPECT_RF3_PARCELS)
}
message("RS parcels: ", nrow(parcels), " in ", nrow(parcel_codes), " codes")

# ---- 6. map geometry -----------------------------------------------------------
write_geo <- function(x, path, precision = 5) {
  unlink(path)
  st_write(x, path, driver = "GeoJSON", quiet = TRUE,
    layer_options = c(paste0("COORDINATE_PRECISION=", precision), "RFC7946=YES"))
}
# GDAL can write a repaired sliver as a geometry collection holding line fragments,
# which the map cannot draw as a fill. Rewrite every feature as one MultiPolygon of
# just its polygon parts, and fail if anything is left that isn't one.
polygons_of <- function(g) {
  switch(g$type,
    Polygon = list(g$coordinates),
    MultiPolygon = g$coordinates,
    GeometryCollection = unlist(lapply(g$geometries, polygons_of), recursive = FALSE),
    list()
  )
}
write_polygons <- function(x, path, precision = 5) {
  write_geo(x, path, precision)
  gj <- fromJSON(path, simplifyVector = FALSE)
  lost_ha <- 0
  keep <- logical(length(gj$features))
  for (i in seq_along(gj$features)) {
    polys <- polygons_of(gj$features[[i]]$geometry)
    gj$features[[i]]$geometry <- list(type = "MultiPolygon", coordinates = polys)
    keep[i] <- length(polys) > 0
    if (!keep[i]) lost_ha <- lost_ha + (gj$features[[i]]$properties$area_ha %||% 0)
  }
  # A sliver cell can be rounded away at write time: drop it, if the land lost is negligible
  if (any(!keep)) message(basename(path), ": dropped ", sum(!keep), " slivers (", lost_ha, " ha)")
  stopifnot("dropped real land" = lost_ha < 5)
  gj$features <- gj$features[keep]
  write_json(gj, path, auto_unbox = TRUE, digits = NA)
  stopifnot("file holds non-polygons" = all(st_geometry_type(st_read(path, quiet = TRUE)) == "MULTIPOLYGON"))
}

rs_land <- pieces |>
  group_by(base) |>
  summarize(.groups = "drop") |>
  st_simplify(dTolerance = 4) |>
  st_make_valid() |>
  st_transform(4326)

# Land cells for the land map: RS land split by every overlay, then dissolved by
# code. The codes are the columns of parcel-codes.json, so the page can colour a
# cell for any scenario with the same logic it uses to count parcels.
buf_union <- function(stops, r) st_union(st_buffer(stops, r))
add_split <- function(cells, poly, flag) {
  cols <- setdiff(names(cells), "geometry")
  cells |>
    split_by(poly, flag) |>
    group_by(across(all_of(c(cols, flag)))) |>
    summarize(.groups = "drop")
}
cells <- pieces |>
  select(base, in_app_ii) |>
  group_by(base, in_app_ii) |>
  summarize(.groups = "drop")
for (r in c(400, 600, 800)) {
  cells <- cells |>
    add_split(buf_union(lrt_open, r), str_c("lrt", r)) |>
    add_split(buf_union(lrt_future, r), str_c("lrtf", r)) |>
    add_split(buf_union(fbus, r), str_c("fs", r))
}
cells <- cells |>
  add_split(ta_150, "ta") |>
  add_split(main_streets, "ms") |>
  add_split(fbus_route_150, "fr") |>
  add_split(nc_1, "nc1") |>
  add_split(nc_2, "nc2")
code_cols <- c("base", "app2", "b_lrt", "b_lrtf", "b_fs", "ta", "ms", "fr", "nc")
cells <- cells |>
  mutate(
    app2 = as.integer(in_app_ii),
    b_lrt = case_when(lrt400 ~ 1L, lrt600 ~ 2L, lrt800 ~ 3L, .default = 4L),
    b_lrtf = case_when(lrtf400 ~ 1L, lrtf600 ~ 2L, lrtf800 ~ 3L, .default = 4L),
    b_fs = case_when(fs400 ~ 1L, fs600 ~ 2L, fs800 ~ 3L, .default = 4L),
    ta = as.integer(ta), ms = as.integer(ms), fr = as.integer(fr),
    nc = case_when(nc2 ~ 2L, nc1 ~ 1L, .default = 0L)
  ) |>
  group_by(across(all_of(code_cols))) |>
  summarize(.groups = "drop")
cells <- cells |>
  mutate(area_ha = round(as.numeric(st_area(geometry)) / 1e4, 2)) |>
  left_join(rename(parcel_codes, parcels = n), by = code_cols) |>
  mutate(parcels = coalesce(parcels, 0L))
stopifnot(
  "cells don't partition RS land" = abs(sum(cells$area_ha) * 1e4 / as.numeric(st_area(rs_union)) - 1) < 0.001,
  "cell codes repeat" = !anyDuplicated(st_drop_geometry(cells)[code_cols])
)
# Parcels sit at points and cells are polygons, so a few boundary parcels can fall in
# a code with no cell. That is harmless (the page counts parcels from parcel-codes.json);
# the cells only carry a count for the popup. Report it.
unmatched <- sum(parcel_codes$n) - sum(cells$parcels)
message("land cells: ", nrow(cells), "; parcels not on a cell code: ", unmatched)
stopifnot("too many parcels missing from the cells" = unmatched / sum(parcel_codes$n) < 0.005)
land_cells <- cells |>
  st_simplify(dTolerance = 4) |>
  st_make_valid()
# Simplifying can collapse a sliver cell to nothing: drop those, if they are negligible
collapsed <- st_is_empty(land_cells)
message("cells collapsed by simplifying: ", sum(collapsed), " (", round(sum(land_cells$area_ha[collapsed]), 2), " ha, ",
  sum(land_cells$parcels[collapsed]), " parcels)")
stopifnot("simplifying removed real land" = sum(land_cells$area_ha[collapsed]) / sum(land_cells$area_ha) < 0.001)
land_cells <- land_cells[!collapsed, ]
stopifnot("invalid land cells" = all(st_is_valid(land_cells)))
land_cells <- land_cells |> st_cast("MULTIPOLYGON") |> st_transform(4326)

# Lines and stops for the map: copied from the infill dashboard build
file.copy(file.path(INFILL, c("lrt-lines.geojson", "lrt.geojson", "fbus-lines.geojson")), OUT, overwrite = TRUE)

# ---- 7. write ------------------------------------------------------------------
write_json(permits_json, file.path(OUT, "permits.json"), auto_unbox = TRUE, digits = NA, na = "null")
write_json(parcel_codes_json, file.path(OUT, "parcel-codes.json"), auto_unbox = FALSE, digits = NA)
write_polygons(rs_land, file.path(OUT, "rs-land.geojson"))
write_polygons(land_cells, file.path(OUT, "land-cells.geojson"))
unlink(file.path(OUT, "areas.geojson"))

files <- c("permits.json", "parcel-codes.json", "rs-land.geojson", "land-cells.geojson")
print(map_dfr(files, \(f) {
  p <- file.path(OUT, f)
  tibble(file = f, kb = round(file.size(p) / 1024, 1),
    gz_kb = round(length(memCompress(readBin(p, "raw", file.size(p)), "gzip")) / 1024, 1))
}))
message("OK: ", n, " permits, ", sum(permits$units_added), " homes")
