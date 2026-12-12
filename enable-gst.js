const {Pool} = require('pg');

const p = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('supabase.co') 
    ? { rejectUnauthorized: false } 
    : undefined
});

p.query("update restaurants set gst_registered=true, gst_state_code='24', gst_rate_bps=500, gst_inclusive=false where slug='ember-and-oak'")
  .then(r => {
    console.log(r.rowCount, 'updated');
    return p.end();
  })
  .catch(e => {
    console.error(e.message);
    process.exit(1);
  });