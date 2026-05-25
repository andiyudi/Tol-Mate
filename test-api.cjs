const http = require('http');

const data = JSON.stringify({
  origin: "Jakarta",
  destination: "Bandung",
  vehicleType: "Car",
  plate: "B 1234 CD",
  balance: 100000
});

const req = http.request(
  'http://localhost:3000/api/analyze',
  {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': data.length
    }
  },
  (res) => {
    console.log(`STATUS: ${res.statusCode}`);
    res.on('data', (d) => process.stdout.write(d));
  }
);
req.on('error', console.error);
req.write(data);
req.end();
