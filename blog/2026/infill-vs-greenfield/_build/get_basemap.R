# Fetch the roads, creeks and water behind the growth map from OpenStreetMap and
# save them as two small files that index.qmd reads. Only needed to refresh them:
#
#   Rscript _build/get_basemap.R
#
# Pass a saved Overpass response as the first argument to skip the download.
library(tidyverse)
library(sf)

map_crs <- 3776
args <- commandArgs(trailingOnly = TRUE)

query <- '[out:json][timeout:100][bbox:53.32,-113.76,53.62,-113.28];
(way["highway"~"^(motorway|trunk|primary|secondary)$"];
way["highway"~"^(tertiary|unclassified)$"](53.325,-113.72,53.40,-113.36);
way["waterway"~"^(river|stream)$"];
way["natural"="water"];relation["natural"="water"];
way["natural"="wood"](53.325,-113.72,53.40,-113.36););
out geom;'

if (length(args) > 0) {
  response <- args[1]
} else {
  response <- tempfile(fileext = ".json")
  download.file(
    str_c("https://overpass-api.de/api/interpreter?data=", URLencode(query, reserved = TRUE)),
    response
  )
}
elements <- jsonlite::fromJSON(response, simplifyVector = FALSE)$elements

frame <- st_bbox(c(xmin = 16000, xmax = 46000, ymin = 5909500, ymax = 5938500), crs = st_crs(map_crs)) %>%
  st_as_sfc()

as_line <- function(geometry) {
  points <- compact(geometry)
  st_linestring(cbind(map_dbl(points, "lon"), map_dbl(points, "lat")))
}
tag <- function(items, key) map_chr(items, function(x) x$tags[[key]] %||% NA_character_)

ways <- keep(elements, function(x) x$type == "way" && length(x$geometry) > 1)
ways <- st_sf(
  highway = tag(ways, "highway"),
  waterway = tag(ways, "waterway"),
  natural = tag(ways, "natural"),
  name = tag(ways, "name"),
  geometry = st_sfc(map(ways, function(x) as_line(x$geometry)), crs = 4326)
) %>%
  st_transform(map_crs)

lines <- ways %>%
  filter(!is.na(highway) | !is.na(waterway)) %>%
  mutate(kind = coalesce(highway, waterway)) %>%
  filter(kind != "stream" | name %in% c("Whitemud Creek", "Blackmud Creek", "Irvine Creek")) %>%
  select(kind, name) %>%
  st_filter(frame) %>%
  st_simplify(dTolerance = 5)

closed <- function(x) {
  st_collection_extract(st_polygonize(st_union(x)), "POLYGON") %>% st_union() %>% st_make_valid()
}

# Lakes and ponds are single ways; the river is a relation of many
lakes <- ways %>% filter(natural == "water") %>% closed()
river <- keep(elements, function(x) x$type == "relation") %>%
  map(function(x) {
    ring <- function(role) {
      members <- keep(x$members, function(m) m$type == "way" && m$role == role && length(m$geometry) > 1)
      if (length(members) == 0) return(NULL)
      closed(st_sfc(map(members, function(m) as_line(m$geometry)), crs = 4326) %>% st_transform(map_crs))
    }
    outer <- ring("outer")
    inner <- ring("inner")
    if (is.null(outer) || is.null(inner)) outer else st_difference(outer, inner)
  }) %>%
  compact() %>%
  do.call(c, .) %>%
  st_union()

tidy_area <- function(x, kind, min_ha) {
  st_sf(kind = kind, geometry = st_cast(st_collection_extract(st_intersection(st_make_valid(x), frame), "POLYGON"), "POLYGON")) %>%
    filter(as.numeric(st_area(geometry)) > min_ha * 1e4) %>%
    st_simplify(dTolerance = 5)
}

areas <- bind_rows(
  tidy_area(st_union(lakes, river), "water", 1),
  tidy_area(ways %>% filter(natural == "wood") %>% closed(), "wood", 1)
)

stopifnot(
  sum(lines$name == "Whitemud Creek", na.rm = TRUE) > 0,
  # the river polygon is there, not just ponds
  max(as.numeric(st_area(areas %>% filter(kind == "water")))) > 2e6
)

write_sf(lines %>% st_transform(4326), "basemap-lines.geojson", delete_dsn = TRUE, layer_options = "COORDINATE_PRECISION=5")
write_sf(areas %>% st_transform(4326), "basemap-areas.geojson", delete_dsn = TRUE, layer_options = "COORDINATE_PRECISION=5")
