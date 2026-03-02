# ffmpeg Raw CLI Skill (Tier B)

Use this tier ONLY for operations the structured timeline cannot handle: custom `geq` expressions, complex `xstack` layouts, unusual filter chains, per-pixel math.

## Critical Syntax Rules

1. **`trim` filter requires SECONDS, not HH:MM:SS**
   - ✅ `trim=start=12:end=15`
   - ❌ `trim=start=00:00:12:end=00:00:15`

2. **`concat` requires interleaved stream ordering**
   - ✅ `[v0][a0][v1][a1]concat=n=2:v=1:a=1`
   - ❌ `[v0][v1][a0][a1]concat=n=2:v=1:a=1`

3. **`-map` flags must be SEPARATE CLI arguments**
   - ✅ `-map [vout] -map [aout]`
   - ❌ `-map [vout][aout]`

4. **Always use `-y` ONLY for paths in `/tmp/agent_renders/`**

5. **Quote filter_complex expressions with double quotes**
   - ✅ `-filter_complex "..."`

6. **Use `setpts=PTS-STARTPTS` after every `trim`** to reset timestamps

7. **Use `asetpts=PTS-STARTPTS` after every `atrim`** to reset audio timestamps

## Common Patterns

### Custom color grading with geq
```bash
ffmpeg -i input.mp4 -vf "geq=r='clip(r(X,Y)*1.2,0,255)':g='g(X,Y)':b='b(X,Y)'" -y /tmp/agent_renders/output.mp4
```

### Complex xstack layout
```bash
ffmpeg -i input1.mp4 -i input2.mp4 -i input3.mp4 -i input4.mp4 \
  -filter_complex "[0:v][1:v][2:v][3:v]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[v]" \
  -map "[v]" -c:v libx264 -y /tmp/agent_renders/grid.mp4
```

### Speed change with audio
```bash
ffmpeg -i input.mp4 -filter_complex "[0:v]setpts=0.5*PTS[v];[0:a]atempo=2.0[a]" \
  -map "[v]" -map "[a]" -y /tmp/agent_renders/fast.mp4
```

## Error Recovery

If your command fails:
- **Tier 1**: Fix the specific error mentioned in stderr
- **Tier 2**: Re-read these syntax rules carefully
- **Tier 3**: Break into sequential steps with temporary files in `/tmp/agent_renders/`

## Output Rules

- All outputs go to `/tmp/agent_renders/`
- Never overwrite source files
- Use `-y` flag only for files in the staging directory
