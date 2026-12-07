-- Older versions marked every HDR video conversion as tone-mapped, which no server said. Forget the guess.
UPDATE `stream_history` SET `tonemapped` = NULL WHERE `tonemapped` = 1;
