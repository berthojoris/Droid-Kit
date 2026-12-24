process.stderr.write(
  'live smoke is opt-in and requires an authorized Factory account; set OMD_LIVE_SMOKE=1 and run the documented command\n',
);
process.exitCode = 2;
