# ffprobe Skill

## Common Queries

### Get resolution, codec, duration
```bash
ffprobe -v quiet -print_format json -show_streams -show_format input.mp4
```

### Get duration only
```bash
ffprobe -v error -show_entries format=duration -of csv=p=0 input.mp4
```

### Get video stream info
```bash
ffprobe -v error -show_entries stream=width,height,codec_name,r_frame_rate -select_streams v:0 -of json input.mp4
```

### Verify output has video stream
```bash
ffprobe -v error -show_entries stream=codec_type -of json output.mp4
```

### Get audio info
```bash
ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -select_streams a:0 -of json input.mp4
```

## Output Formats

- `-of json` — structured JSON (preferred for parsing)
- `-of csv=p=0` — bare value, no headers
- `-of default=noprint_wrappers=1:nokey=1` — bare value

## Notes

- Always use `-v error` or `-v quiet` to suppress banner/info output
- Use `-select_streams v:0` to target the first video stream
- `r_frame_rate` returns a fraction like `30000/1001` — divide for decimal fps
