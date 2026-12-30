delete global.DOMMatrix; // Fix for pdf-parse in Node.js 21+
const express = require('express');
require('dotenv').config();
const cors = require('cors');
const jwt = require('jsonwebtoken');
const connectDB = require('./config/db');
const User = require('./databases/User');
const resumeRoutes = require('./routes/resumeRoutes');

const PORT = process.env.PORT || 5050;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is not set. Refusing to start server.');
}

const app = express();

// Middleware
const allowedOrigins = [
  process.env.CLIENT_URL,
  'http://localhost:3000',
  'https://interviewhub-two.vercel.app',
  'https://interview-hub-flame.vercel.app',
].filter(Boolean);

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));

app.use(express.json()); // To parse JSON bodies
app.use(express.urlencoded({ extended: false })); // To parse URL-encoded bodies

// --- API Routes ---
app.use('/api/experiences', require('./routes/experienceRoute'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/resume', resumeRoutes);

// Basic route for testing
app.get('/', (req, res) => {
  res.send('API is running...');
});

// we will create a SIGNUP route 
app.post('/api/auth/signup',async(req,res)=>{
try{
    const {username,email,password}=req.body;
    let user=await User.findOne({email});
    if(user){
        return res.status(400).json({message:'User with this email already exists.'});
    }
    user = new User({ username, email, password });
    await user.save();
    res.status(201).json({ message: 'User created successfully!!' });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
});

// Login route
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials.' });
    }
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials.' });
    }
    const payload = { user: { id: user.id, username: user.username } };
    jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' }, (err, token) => {
      if (err) {
        console.error('JWT sign error:', err);
        return res.status(500).json({ message: 'Something went wrong. Please try again.' });
      }
      res.json({
        token: token,
        username: user.username,
      });
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
});

const startServer = async () => {
  try {
    await connectDB();
    app.listen(PORT, () => {
      console.log(`Server is running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start the server:', error);
    process.exit(1);
  }
};

startServer();
