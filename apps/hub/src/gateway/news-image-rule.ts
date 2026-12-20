export const newsImageRule = [
  "Vid ny artikel, sök först i riks__search_images. Välj en relevant användbar bild med byline och bildtext. Undvik en bild som redan använts de senaste 48 timmarna.",
  "Prova minst två olika sökord när inget passar. Bedöm om en översiktskarta hjälper läsaren. Sök i så fall även efter en passande karta. För en svensk ort i rubriken, sök exakt 'karta Ort', exempelvis 'karta Finnerödja', för att begära en ortskarta som reserv. Ange aldrig enskilda adresser.",
  "Om ingen träff passar, skicka det färdiga utkastet med image null och image_ok false. Stringer provar begärd ortskarta och väljer annars en generell blyertsskiss. Bilden laddas upp i Bildnotisen före utkastet. Hitta aldrig på ett bild-id. Om bildsteget misslyckas, rapportera Bild saknas och skälet. Kontrollera efteråt att image.src finns och image_ok är true.",
].join(" ");
