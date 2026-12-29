const Experience = require('../databases/experienceModel');

const getAllExperiences = async (req, res) => {
    try {
        const parsedPage = parseInt(req.query.page, 10);
        const parsedLimit = parseInt(req.query.limit, 10);
        const page = Number.isNaN(parsedPage) || parsedPage < 1 ? 1 : parsedPage;
        const limit = Number.isNaN(parsedLimit) || parsedLimit < 1 ? 20 : Math.min(parsedLimit, 50);
        const skip = (page - 1) * limit;

        const [experiences, total] = await Promise.all([
            Experience.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit),
            Experience.countDocuments({}),
        ]);

        res.status(200).json({
            experiences,
            page,
            totalPages: Math.ceil(total / limit),
            total,
        });
    } catch (error) {
        console.error('Error fetching experiences:', error);
        res.status(500).json({ message: 'Something went wrong. Please try again.' });
    }
};

const getMyExperiences = async (req, res) => {
    try {
        const username = req.user.username;
        const experiences = await Experience.find({ username }).sort({ createdAt: -1 });
        res.status(200).json(experiences);
    } catch (error) {
        console.error('Error fetching user experiences:', error);
        res.status(500).json({ message: 'Something went wrong. Please try again.' });
    }
};

const createExperience = async (req, res) => {
    try {
        const username = req.user.username;
        const { role, company, experience } = req.body;

        if (!role || !company || !experience) {
            return res.status(400).json({ message: 'Please fill all fields' });
        }

        const newExperience = await Experience.create({
            username,
            role,
            company,
            experience,
        });

        res.status(201).json(newExperience);
    } catch (error) {
        console.error('Error creating experience:', error);
        res.status(500).json({ message: 'Something went wrong. Please try again.' });
    }
};

module.exports = {
    getAllExperiences,
    getMyExperiences,
    createExperience,
};