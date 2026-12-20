# Download the City of Edmonton's proposed RS zone amendment layers
# (Instant App "Proposed RS Zone Amendments Reference Map",
# appid 1c78f260867744a8a5704682f5fe03fc, web map e3c95d2784a348a3a222252677176a81),
# the Main Streets Overlay parking maximum area (Zoning Bylaw 20001 s. 5.80 Appendix I),
# and the current RS zoning polygons, and save them as GeoJSON in layers/.
# Run from the post directory:
#   Rscript _get_layers.R
library(sf)
library(stringr)

base <- "https://gis.edmonton.ca/arcgishosting/rest/services/Hosted"
layers <- c(
  appendix_i_rf3 = "Appendix_I_RF3_WEB1_view",
  appendix_ii_mno = "Appendix_II_MNO_WEB_view",
  appendix_iii_rmh = "Appendix_III_RMH_WEB_view",
  appendix_iv_transit_avenues_150m = "Appendix_IV_Transit_Avenues_150m_Buffer_view",
  parking_max_main_streets = "Parking_Maximums_MSO_NoBuffers"
)

for (name in names(layers)) {
  service <- str_glue("{base}/{layers[[name]]}/FeatureServer/0")
  n <- jsonlite::fromJSON(
    str_glue("{service}/query?where=1%3D1&returnCountOnly=true&f=json")
  )$count
  x <- st_read(
    str_glue("{service}/query?where=1%3D1&outFields=*&outSR=4326&f=geojson"),
    quiet = TRUE
  )
  # maxRecordCount is 1000; fail rather than silently truncate
  stopifnot(nrow(x) == n, n < 1000)
  out <- str_glue("layers/{name}.geojson")
  st_write(x, out, delete_dsn = TRUE, quiet = TRUE)
  message(name, ": ", nrow(x), " features -> ", out)
}

# Current RS zoning: "Zoning Bylaw Geographical Data" (Socrata fixa-tstc)
soda <- "https://data.edmonton.ca/resource/fixa-tstc"
n_rs <- as.integer(jsonlite::fromJSON(
  str_glue("{soda}.json?$select=count(*)&$where=zoning%3D%27RS%27")
)[[1]])
rs <- st_read(
  str_glue("{soda}.geojson?$where=zoning%3D%27RS%27&$limit=50000"),
  quiet = TRUE
)
stopifnot(nrow(rs) == n_rs, n_rs > 0)
st_write(rs, "layers/rs_zoning.geojson", delete_dsn = TRUE, quiet = TRUE)
message("rs_zoning: ", nrow(rs), " features")

writeLines(format(Sys.Date()), "layers/downloaded.txt")
